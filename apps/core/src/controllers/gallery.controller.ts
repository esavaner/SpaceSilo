import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Err } from '@/common/api-message';
import { GalleryService } from '@/services/gallery.service';
import { User } from '@/decorators/user.decorator';
import { FindGalleryImagesRequest, GalleryScanRequest, type TokenPayload } from '@repo/shared/server';
import { Roles } from '@/decorators/roles.decorator';

const parseOptionalBooleanQuery = (value: unknown) => {
  if (value === undefined) {
    return undefined;
  }

  if (value === true || value === 'true') {
    return true;
  }

  if (value === false || value === 'false') {
    return false;
  }

  throw Err.BadRequest('api.commonFieldMustBeBoolean');
};

@Controller('gallery')
export class GalleryController {
  constructor(private readonly galleryService: GalleryService) {}

  @Get()
  findAll(
    @Query() query: FindGalleryImagesRequest,
    @Query('trash') trash: string | undefined,
    @User() user: TokenPayload
  ) {
    return this.galleryService.findAll(
      {
        ...query,
        trash: parseOptionalBooleanQuery(trash),
      },
      user
    );
  }

  @Get('timeline')
  timeline(@Query() query: FindGalleryImagesRequest, @User() user: TokenPayload) {
    return this.galleryService.timeline(query, user);
  }

  @Get('stats')
  getStats(@User() user: TokenPayload) {
    return this.galleryService.getStats(user);
  }

  @Get('scan/status')
  @Roles('admin', 'owner')
  getScanStatus() {
    return this.galleryService.getScanStatus();
  }

  @Post('scan')
  @Roles('admin', 'owner')
  scan(@Body() dto: GalleryScanRequest, @User() user: TokenPayload) {
    return this.galleryService.scan(user.sub, dto);
  }
}
