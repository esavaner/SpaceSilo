import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MediaService } from '@/services/media.service';
import { MediaBulkActionRequest, MediaBulkScopeRequest, UploadMediaRequest, type TokenPayload } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import type { Response } from 'express';
import { Auth, AuthType } from '@/decorators/auth.decorator';

const GALLERY_CACHE_CONTROL_HEADER = 'private, max-age=31536000, immutable';

type UploadedImageFile = {
  buffer?: Buffer;
  originalname: string;
};

@Controller('gallery/photo')
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  async uploadFile(
    @UploadedFile() file: UploadedImageFile,
    @Body() body: UploadMediaRequest,
    @User() user: TokenPayload
  ) {
    const photo = await this.mediaService.create(file, body, user);
    return photo;
  }

  @Patch('trash')
  trashMany(@Body() dto: MediaBulkActionRequest, @User() user: TokenPayload) {
    return this.mediaService.trashMany(dto.photoIds, user);
  }

  @Patch('restore')
  restoreMany(@Body() dto: MediaBulkActionRequest, @User() user: TokenPayload) {
    return this.mediaService.restoreMany(dto.photoIds, user);
  }

  @Patch('restore-all')
  restoreAll(@Body() dto: MediaBulkScopeRequest, @User() user: TokenPayload) {
    return this.mediaService.restoreAll(user, dto?.groupIds);
  }

  @Delete('permanent')
  removeManyPermanently(@Body() dto: MediaBulkActionRequest, @User() user: TokenPayload) {
    return this.mediaService.removeManyPermanently(dto.photoIds, user);
  }

  @Delete('trash')
  removeAllTrashed(@Body() dto: MediaBulkScopeRequest, @User() user: TokenPayload) {
    return this.mediaService.removeAllTrashed(user, dto?.groupIds);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() user: TokenPayload) {
    return this.mediaService.findOne(id, user);
  }

  @Get(':id/info')
  findInfo(@Param('id') id: string, @User() user: TokenPayload) {
    return this.mediaService.findInfo(id, user);
  }

  @Get(':id/file')
  @Auth(AuthType.Bearer, AuthType.Viewer)
  @Header('Cache-Control', GALLERY_CACHE_CONTROL_HEADER)
  @Header('Vary', 'Authorization')
  async findImage(
    @Param('id') id: string,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response,
    @Headers('range') range?: string
  ) {
    return await this.mediaService.findImage(id, user, response, range);
  }

  @Post(':id/viewer-token')
  createViewerToken(@Param('id') id: string, @User() user: TokenPayload) {
    return this.mediaService.createViewerToken(id, user);
  }

  @Get(':id/preview')
  @Auth(AuthType.Bearer, AuthType.Viewer)
  @Header('Vary', 'Authorization')
  async findPreview(
    @Param('id') id: string,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response
  ) {
    response.setHeader('Cache-Control', 'no-store');
    const preview = await this.mediaService.findPreview(id, user);
    response.setHeader('Cache-Control', GALLERY_CACHE_CONTROL_HEADER);
    return preview;
  }

  @Get(':id/thumbnail')
  @Header('Vary', 'Authorization')
  async findThumbnail(
    @Param('id') id: string,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response
  ) {
    response.setHeader('Cache-Control', 'no-store');
    const thumbnail = await this.mediaService.findThumbnail(id, user);
    response.setHeader('Cache-Control', GALLERY_CACHE_CONTROL_HEADER);
    return thumbnail;
  }

  // @Patch(":id")
  // update(@Param("id") id: string, @Body() updatePhotoDto: UpdatePhotoDto) {
  //   return this.galleryService.update(+id, updatePhotoDto);
  // }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload) {
    return this.mediaService.remove(id, user);
  }
}
