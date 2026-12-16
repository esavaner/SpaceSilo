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
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { GalleryUploadInterceptor } from '@/common/gallery-upload.interceptor';
import { MediaService, type UploadedImageFile } from '@/services/media.service';
import {
  ChangeCaptureDateRequest,
  MediaBulkActionRequest,
  MediaBulkScopeRequest,
  UploadMediaRequest,
  type TokenPayload,
} from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import type { Request, Response } from 'express';
import { Auth, AuthType } from '@/decorators/auth.decorator';

const GALLERY_CACHE_CONTROL_HEADER = 'private, max-age=31536000, immutable';

@Controller('gallery/photo')
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Post()
  @UseInterceptors(GalleryUploadInterceptor)
  uploadFile(
    @UploadedFile() file: UploadedImageFile | undefined,
    @Body() body: UploadMediaRequest,
    @User() user: TokenPayload,
    @Req() request: Request
  ) {
    return this.mediaService.create(file, body, user, request.signal);
  }

  @Patch('capture-date')
  changeCaptureDate(@Body() dto: ChangeCaptureDateRequest, @User() user: TokenPayload) {
    return this.mediaService.changeCaptureDate(dto, user);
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

  @Get([':id/file', ':id/components/:fileId/file'])
  @Auth(AuthType.Bearer, AuthType.Viewer)
  @Header('Cache-Control', GALLERY_CACHE_CONTROL_HEADER)
  @Header('Vary', 'Authorization')
  findImage(
    @Param('id') id: string,
    @Param('fileId') fileId: string | undefined,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response,
    @Headers('range') range?: string
  ) {
    return this.mediaService.findImage(id, user, response, range, fileId);
  }

  @Post([':id/viewer-token', ':id/components/:fileId/viewer-token'])
  createViewerToken(@Param('id') id: string, @Param('fileId') fileId: string | undefined, @User() user: TokenPayload) {
    return this.mediaService.createViewerToken(id, user, fileId);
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
    response.setHeader('Cache-Control', 'private, no-cache');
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
    response.setHeader('Cache-Control', 'private, no-cache');
    return thumbnail;
  }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload) {
    return this.mediaService.remove(id, user);
  }
}
