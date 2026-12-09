import { Body, Controller, Delete, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  DeviceMediaHashCheckRequest,
  DeviceMediaUploadChunkRequest,
  DeviceMediaUploadFinalizeRequest,
  DeviceMediaUploadStartRequest,
  type TokenPayload,
} from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { DeviceMediaService } from '@/services/device-media.service';
import { DeviceMediaUploadService } from '@/services/device-media-upload.service';

@Controller('gallery/device-media')
export class DeviceMediaController {
  constructor(
    private readonly deviceMedia: DeviceMediaService,
    private readonly uploads: DeviceMediaUploadService
  ) {}

  @Post('check')
  check(@Body() dto: DeviceMediaHashCheckRequest, @User() user: TokenPayload) {
    return this.deviceMedia.check(dto, user);
  }

  @Post('upload')
  start(@Body() dto: DeviceMediaUploadStartRequest, @User() user: TokenPayload) {
    return this.uploads.start(dto, user);
  }

  @Post('upload/:sessionId/chunks/:componentId')
  @UseInterceptors(FileInterceptor('chunk'))
  chunk(
    @Param('sessionId') sessionId: string,
    @Param('componentId') componentId: string,
    @Body() dto: DeviceMediaUploadChunkRequest,
    @UploadedFile() file: { buffer?: Buffer; originalname?: string },
    @User() user: TokenPayload
  ) {
    return this.uploads.writeChunk(sessionId, componentId, dto.offset, file, user);
  }

  @Post('upload/:sessionId/finalize')
  finalize(
    @Param('sessionId') sessionId: string,
    @Body() dto: DeviceMediaUploadFinalizeRequest,
    @User() user: TokenPayload
  ) {
    return this.uploads.finalize(sessionId, dto, user);
  }

  @Delete('upload/:sessionId')
  cancel(@Param('sessionId') sessionId: string, @User() user: TokenPayload) {
    return this.uploads.cancel(sessionId, user);
  }
}
