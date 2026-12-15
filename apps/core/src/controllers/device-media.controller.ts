import {
  Body,
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  Param,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  DeviceMediaHashCheckRequest,
  DeviceMediaUploadChunkRequest,
  DeviceMediaUploadFinalizeRequest,
  DeviceMediaUploadStartRequest,
  type TokenPayload,
} from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { DeviceMediaService } from '@/services/device-media.service';
import { DeviceMediaUploadService } from '@/services/device-media-upload.service';

class ChunkInterceptor extends FileInterceptor('chunk', { limits: { fileSize: DEVICE_MEDIA_UPLOAD_CHUNK_MAX } }) {
  async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException('api.deviceMediaUploadChunkLimit');
      }
      throw error;
    }
  }
}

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
  @UseInterceptors(ChunkInterceptor)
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
