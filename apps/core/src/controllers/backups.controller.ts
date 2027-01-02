import { Body, Controller, Delete, Get, Param, Patch, Post, Req, Res } from '@nestjs/common';
import {
  BackupHoldRequest,
  BackupAllowanceRequest,
  BackupSpacePreviewRequest,
  CreateIncomingBackupRequest,
  BrowseBackupRequest,
  CreateBackupRequest,
  DeleteBackupDataRequest,
  RestoreBackupRequest,
  type TokenPayload,
  UpdateBackupFreezeRequest,
  UpdateBackupPinRequest,
  UpdateBackupReserveRequest,
  UpdateBackupRequest,
} from '@repo/shared/server';
import type { Request, Response } from 'express';
import { Auth } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { BackupsService } from '@/services/backups.service';

@Controller('backups')
export class BackupsController {
  constructor(private readonly backupsService: BackupsService) {}

  @Get()
  findAll(@User() user: TokenPayload) {
    return this.backupsService.findAll(user);
  }

  @Post('incoming')
  createIncoming(@Body() dto: CreateIncomingBackupRequest, @User() user: TokenPayload) {
    return this.backupsService.create('incoming', dto, user);
  }

  @Post('outgoing')
  createOutgoing(@Body() dto: CreateBackupRequest, @User() user: TokenPayload) {
    return this.backupsService.create('outgoing', dto, user);
  }

  @Patch('space')
  updateReserve(@Body() dto: UpdateBackupReserveRequest, @User() user: TokenPayload) {
    return this.backupsService.updateReserve(dto.reserveMiB, user);
  }

  @Post('space/preview')
  preview(@Body() dto: BackupSpacePreviewRequest, @User() user: TokenPayload) {
    return this.backupsService.previewSpace(dto.sourceServerKey, user);
  }

  @Patch(':id/allowance')
  allowance(@Param('id') id: string, @Body() dto: BackupAllowanceRequest, @User() user: TokenPayload) {
    return this.backupsService.allowance(id, dto.allowanceMiB, user);
  }

  @Post(':id/recount')
  recount(@Param('id') id: string, @User() user: TokenPayload) {
    return this.backupsService.recount(id, user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBackupRequest, @User() user: TokenPayload) {
    return this.backupsService.update(id, dto, user);
  }

  @Post(':id/trigger')
  trigger(@Param('id') id: string, @User() user: TokenPayload) {
    return this.backupsService.trigger(id, user);
  }

  @Post(':id/stop')
  stop(@Param('id') id: string, @User() user: TokenPayload) {
    return this.backupsService.stop(id, user);
  }

  @Patch(':id/freeze')
  freeze(@Param('id') id: string, @Body() dto: UpdateBackupFreezeRequest, @User() user: TokenPayload) {
    return this.backupsService.freeze(id, dto.frozen, user);
  }

  @Post(':id/browse')
  browse(@Param('id') id: string, @Body() dto: BrowseBackupRequest, @User() user: TokenPayload) {
    return this.backupsService.browse(id, dto, user);
  }

  @Post(':id/restore')
  restore(@Param('id') id: string, @Body() dto: RestoreBackupRequest, @User() user: TokenPayload) {
    return this.backupsService.restore(id, dto, user);
  }

  // Peers authenticate with a signed, single-use request instead of a user session.
  @Post('peer')
  @Auth('public')
  peer(@Req() req: Request, @Res() res: Response) {
    return this.backupsService.peer(req, res);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload) {
    return this.backupsService.remove(id, user);
  }

  @Post(':id/hold/preview')
  previewHold(@Param('id') id: string, @Body() dto: BackupHoldRequest, @User() user: TokenPayload) {
    return this.backupsService.previewHold(id, dto.holdDays, user);
  }

  @Patch(':id/hold')
  updateHold(@Param('id') id: string, @Body() dto: BackupHoldRequest, @User() user: TokenPayload) {
    return this.backupsService.updateHold(id, dto, user);
  }

  @Patch(':id/snapshots/:snapshot')
  setSnapshotPin(
    @Param('id') id: string,
    @Param('snapshot') snapshot: string,
    @Body() dto: UpdateBackupPinRequest,
    @User() user: TokenPayload
  ) {
    return this.backupsService.setSnapshotPin(id, snapshot, dto.pinned, user);
  }

  @Delete(':id/snapshots/:snapshot')
  deleteSnapshot(
    @Param('id') id: string,
    @Param('snapshot') snapshot: string,
    @Body() dto: DeleteBackupDataRequest,
    @User() user: TokenPayload
  ) {
    return this.backupsService.deleteData(id, dto, user, snapshot);
  }

  @Delete(':id/retained')
  clearRetained(@Param('id') id: string, @Body() dto: DeleteBackupDataRequest, @User() user: TokenPayload) {
    return this.backupsService.deleteData(id, dto, user);
  }
}
