import { Body, Controller, Header, Post, Query, Req } from '@nestjs/common';
import {
  CommitTransferRequest,
  CompleteTransferRequest,
  LocalTransferRequest,
  PrepareTransferEntryRequest,
  ReadTransferChunkRequest,
  StartFileTransferRequest,
  type TokenPayload,
  TransferManifestRequest,
  WriteTransferChunkRequest,
} from '@repo/shared/server';
import type { Request } from 'express';
import { FILE_TRANSFER_PATH } from '@repo/shared/common';
import { User } from '@/decorators/user.decorator';
import { FileTransferService } from '@/services/file-transfer.service';

@Controller(FILE_TRANSFER_PATH)
export class FileTransferController {
  constructor(private readonly transfers: FileTransferService) {}

  @Post('start')
  start(@Body() dto: StartFileTransferRequest, @User() user: TokenPayload) {
    return this.transfers.start(dto, user);
  }

  @Post('snapshot')
  @Header('Cache-Control', 'private, no-store')
  snapshot(@Body() dto: TransferManifestRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.snapshot(dto, user, req.signal);
  }

  @Post('read')
  @Header('Cache-Control', 'private, no-store')
  read(@Body() dto: ReadTransferChunkRequest, @User() user: TokenPayload) {
    return this.transfers.read(dto, user);
  }

  @Post('prepare')
  prepare(@Body() dto: PrepareTransferEntryRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.prepare(dto, user, req.signal);
  }

  @Post('write')
  write(@Query() dto: WriteTransferChunkRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.write(dto, user, req);
  }

  @Post('commit')
  commit(@Body() dto: CommitTransferRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.commit(dto, user, req.signal);
  }

  @Post('complete')
  complete(@Body() dto: CompleteTransferRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.complete(dto, user, req.signal);
  }

  @Post('local')
  local(@Body() dto: LocalTransferRequest, @User() user: TokenPayload, @Req() req: Request) {
    return this.transfers.local(dto, user, req.signal);
  }
}
