import { Injectable } from '@nestjs/common';
import { DAY_MS, isNonNegativeSafeInteger, isRecord } from '@repo/shared/common';
import type { ApproveRecoveryRequest, RecoveryDetailsRequest, RecoveryGrant } from '@repo/shared/server';
import type { Request, Response } from 'express';
import { Err } from '@/common/api-message';
import { snapshotPath } from '@/common/backup-manifest';
import { BackupPeerError, createBackupKeys, pairKey, receiveSigned } from '@/common/backup-peer';
import { readSnapshotChunk } from '@/common/backup-restore';
import { PrismaService } from '@/common/prisma.service';
import { recoveryDates, recoveryDetails, recoveryPeer, selectedPoint } from '@/common/recovery-point';
import { BackupRunner } from './backup-runner.service';
import { SettingsService } from './settings.service';

const denied = () => Err.Forbidden('api.backup.peer');

@Injectable()
export class RecoverySource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: BackupRunner,
    private readonly settings: SettingsService
  ) {}

  private async incoming(id: string) {
    const backup = await this.prisma.backup.findUnique({ where: { id } });
    if (backup?.direction !== 'incoming') throw Err.NotFound('api.backupsErrorNotFound');
    return backup;
  }

  async dates(id: string) {
    return recoveryDates(await this.incoming(id));
  }

  async details(dto: RecoveryDetailsRequest) {
    return recoveryDetails(await this.incoming(dto.backupId), dto).catch(() => {
      throw Err.Conflict('api.backup.damaged');
    });
  }

  approve({ id, backupId, snapshot, revision, replacement, publicKey: peerKey }: ApproveRecoveryRequest) {
    return this.runner.exclusive(backupId, async () => {
      const backup = await this.incoming(backupId);
      await selectedPoint(backup, { backupId, snapshot, revision });
      const previous = await this.prisma.recoveryGrant.findUnique({ where: { id } });
      const expiresAt = new Date(Date.now() + DAY_MS);
      if (previous) {
        if (
          previous.released ||
          previous.peerKey !== peerKey ||
          previous.snapshot !== snapshot ||
          previous.backupId !== backupId ||
          previous.revision !== revision ||
          previous.replacement !== replacement
        )
          throw denied();
        await this.prisma.recoveryGrant.update({ where: { id }, data: { expiresAt } });
        return { publicKey: previous.publicKey };
      }
      const keys = createBackupKeys(id);
      pairKey({ pairId: id, peerKey, ...keys });
      await this.prisma.recoveryGrant.create({
        data: { id, backupId, snapshot, revision, replacement, peerKey, ...keys, expiresAt },
      });
      return { publicKey: keys.publicKey };
    });
  }

  async peer(req: Request, res: Response) {
    this.settings.assertServerAvailable('admin');
    const id = req.get('x-backup-pair');
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw denied();
    const grant = await this.prisma.recoveryGrant.findUnique({ where: { id } });
    if (!grant) throw denied();
    return receiveSigned(this.prisma, recoveryPeer(grant), req, res, async (op, data, bytes) => {
      if (bytes.length) throw denied();
      return this.runner.exclusive(grant.backupId, async () => {
        const current = await this.prisma.recoveryGrant.findUnique({ where: { id } });
        if (!current) throw denied();
        // A lost reply can be retried after expiry or even after the retained
        // pair is cleared. A closed grant can never claim this date again.
        if (op === 'release') {
          await this.prisma.recoveryGrant.update({ where: { id }, data: { released: true, held: false } });
          return { released: true };
        }
        if (current.released) throw denied();
        if (current.expiresAt.getTime() <= Date.now()) throw new BackupPeerError('api.backup.approvalExpired');
        return this.read(current, op, data);
      });
    });
  }

  private async read(grant: RecoveryGrant, op: string, data: unknown) {
    const backup = await this.incoming(grant.backupId);
    if (op === 'preview' || op === 'claim') {
      const point = await selectedPoint(backup, grant, op === 'claim').catch(() => {
        throw new BackupPeerError('api.backup.damaged');
      });
      if (op === 'claim' && !grant.held)
        await this.prisma.recoveryGrant.update({ where: { id: grant.id }, data: { held: true } });
      return point;
    }
    if (
      op !== 'read' ||
      !grant.held ||
      !isRecord(data) ||
      typeof data.path !== 'string' ||
      !isNonNegativeSafeInteger(data.offset)
    )
      throw denied();
    const { path, offset } = data;
    if (path !== 'manifest.ndjson' && path !== 'recovery.ndjson') snapshotPath('.', path);
    return readSnapshotChunk(backup, grant.snapshot, path, offset).catch(() => {
      throw new BackupPeerError('api.backup.damaged');
    });
  }
}
