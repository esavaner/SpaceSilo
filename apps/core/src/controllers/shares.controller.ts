import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import {
  API_PREFIX_PATH,
  BrowseShareRequest,
  CreateShareRequest,
  OpenShareRequest,
  ShareItemRequest,
  UpdateShareRequest,
  type TokenPayload,
} from '@repo/shared/server';
import type { Request, Response } from 'express';
import { Auth, AuthType } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { grantSeconds, SharesService } from '@/services/shares.service';

@Controller('shares')
export class SharesController {
  constructor(private readonly shares: SharesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@User() user: TokenPayload) {
    return this.shares.list(user);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@User() user: TokenPayload, @Body() dto: CreateShareRequest) {
    return this.shares.create(user, dto);
  }

  @Post(':id/copy')
  @Header('Cache-Control', 'no-store')
  copy(@User() user: TokenPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.shares.copy(user, id);
  }

  @Patch(':id')
  @HttpCode(204)
  update(@User() user: TokenPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateShareRequest) {
    return this.shares.update(user, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  revoke(@User() user: TokenPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.shares.revoke(user, id);
  }
}

const grantCookie = 'spacesilo_guest';
const readGrant = (request: Request) =>
  request.headers.cookie
    ?.split(/;\s*/)
    .find((part) => part.startsWith(grantCookie + '='))
    ?.slice(grantCookie.length + 1) ?? '';

@Auth(AuthType.None)
@UseGuards(ThrottlerGuard)
@Controller('guest')
export class GuestSharesController {
  constructor(private readonly shares: SharesService) {}

  @Post(':id/open')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  async open(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenShareRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    const { page, grant } = await this.shares.open(id, dto);
    response.cookie(grantCookie, grant, {
      path: API_PREFIX_PATH + '/guest/' + id,
      maxAge: grantSeconds * 1000,
      httpOnly: true,
      sameSite: 'strict',
      secure: request.secure || request.headers.origin?.startsWith('https://'),
    });
    return page;
  }

  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  async browse(@Param('id', ParseUUIDPipe) id: string, @Query() query: BrowseShareRequest, @Req() request: Request) {
    const link = await this.shares.authorize(id, readGrant(request));
    return this.shares.page(link, query.item, query.skip);
  }

  @Get(':id/archive')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async archive(@Param('id', ParseUUIDPipe) id: string, @Query() query: ShareItemRequest, @Req() request: Request) {
    const link = await this.shares.authorize(id, readGrant(request));
    return this.shares.archive(link, query.item ?? '', request.signal);
  }

  // Loading a grid should not consume the guest's preview or download allowance.
  @Get(':id/thumbnail')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  async thumbnail(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ShareItemRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    const item = query.item ?? '';
    const link = await this.shares.authorize(id, readGrant(request), item);
    return this.shares.content(link, item, 'thumbnail', response);
  }

  @Get([':id/preview', ':id/download'])
  @Throttle({ default: { limit: 180, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  async content(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ShareItemRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers('range') range?: string
  ) {
    const item = query.item ?? '';
    const link = await this.shares.authorize(id, readGrant(request), item);
    const mode = /\/download\/?$/i.test(request.path) ? 'download' : 'preview';
    return this.shares.content(link, item, mode, response, range);
  }
}
