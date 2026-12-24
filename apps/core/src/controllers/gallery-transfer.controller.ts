import { Body, Controller, Header, Post, Req } from '@nestjs/common';
import {
  CommitGalleryTransferRequest,
  CompleteTransferRequest,
  GallerySnapshotRequest,
  ReadGalleryChunkRequest,
  StartGalleryTransferRequest,
  type TokenPayload,
} from '@repo/shared/server';
import type { Request } from 'express';
import { GALLERY_TRANSFER_PATH } from '@repo/shared/common';
import { User } from '@/decorators/user.decorator';
import { GalleryTransferService } from '@/services/gallery-transfer.service';

@Controller(GALLERY_TRANSFER_PATH)
export class GalleryTransferController {
  constructor(private readonly transfers: GalleryTransferService) {}

  @Post('start')
  start(@Body() dto: StartGalleryTransferRequest, @User() user: TokenPayload) {
    return this.transfers.start(dto, user);
  }

  @Post('snapshot')
  @Header('Cache-Control', 'private, no-store')
  snapshot(@Body() dto: GallerySnapshotRequest, @User() user: TokenPayload) {
    return this.transfers.snapshot(dto, user);
  }

  @Post('read')
  @Header('Cache-Control', 'private, no-store')
  read(@Body() dto: ReadGalleryChunkRequest, @User() user: TokenPayload) {
    return this.transfers.read(dto, user);
  }

  @Post('commit')
  commit(@Body() dto: CommitGalleryTransferRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.commit(dto, user, req.signal);
  }

  @Post('complete')
  complete(@Body() dto: CompleteTransferRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.complete(dto, user, req.signal);
  }
}
