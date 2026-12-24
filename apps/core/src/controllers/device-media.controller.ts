import {
  Body,
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  HttpCode,
  HttpStatus,
  Param,
  PayloadTooLargeException,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { DEVICE_MEDIA_PATH, DEVICE_MEDIA_UPLOAD_CHUNK_MAX } from '@repo/shared/common';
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

class ChunkInterceptor extends FileInterceptor('chunk', {
  limits: { fileSize: DEVICE_MEDIA_UPLOAD_CHUNK_MAX, files: 1, fields: 1, fieldSize: 32, fieldNameSize: 32 },
}) {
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

@Controller(DEVICE_MEDIA_PATH)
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

  @Post('upload/:sessionId/components/:componentId')
  component(
    @Param('sessionId') sessionId: string,
    @Param('componentId') componentId: string,
    @Req() request: Request,
    @User() user: TokenPayload
  ) {
    return this.uploads.writeChunk(sessionId, componentId, 0, { stream: request }, user);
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
  @HttpCode(HttpStatus.NO_CONTENT)
  cancel(@Param('sessionId') sessionId: string, @User() user: TokenPayload) {
    return this.uploads.cancel(sessionId, user);
  }
}
