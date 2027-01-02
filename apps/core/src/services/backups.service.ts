import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { hasServerWideAccess, isRecord, sanitizeServerKey } from '@repo/shared/common';
import {
  type Backup,
  type BackupHoldRequest,
  type BackupSnapshot,
  type BrowseBackupRequest,
  type CreateIncomingBackupRequest,
  type DeleteBackupDataRequest,
  type RestoreBackupRequest,
  type TokenPayload,
  type UpdateBackupRequest,
} from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { Err, invalidPath } from '@/common/api-message';
import { backupConfig, backupOptions, backupResponse, nextRun } from '@/common/backup-config';
import {
  approval,
  BackupPeerError,
  createBackupKeys,
  pairKey,
  peerCall,
  receivePeer,
  type BackupCall,
} from '@/common/backup-peer';
import { browseSnapshots, receiveRestore, restoreBackup } from '@/common/backup-restore';
import {
  forgetSnapshot,
  receiveSnapshot,
  receivingSnapshot,
  refreshDuringRestore,
  recoverPublication,
} from '@/common/backup-snapshot-receiver';
import {
  previewHold,
  publicSnapshot,
  snapshotDate,
  snapshotDirectory,
  snapshotInventory,
  snapshotRevision,
} from '@/common/backup-snapshot-store';
import { isUniqueConflict, PrismaService } from '@/common/prisma.service';
import { reconcileWrite } from '@/common/backup-usage';
import { BackupRunner } from './backup-runner.service';
import { BackupSpaceService } from './backup-space.service';
import { BackupStorageService } from './backup-storage.service';
import { FileStorageService } from './file-storage.service';
import { GalleryService } from './gallery.service';
import { SettingsService } from './settings.service';

function assertBackupAccess(user: TokenPayload) {
  if (!hasServerWideAccess(user.role)) throw Err.Unauthorized('api.backupsManageUnauthorized');
}

function assertConfirmed(backup: Backup) {
  if (backup.pending || backup.unlinked) throw Err.Conflict('api.backup.pending');
  if (backup.direction !== 'outgoing') throw Err.BadRequest('api.backupsOutgoingTriggerOnly');
}

const unlink = { unlinked: true, active: false, pending: false, nextRunAt: null, sealedKey: null, peerKey: null };

@Injectable()
export class BackupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: BackupRunner,
    private readonly space: BackupSpaceService,
    private readonly backupStorage: BackupStorageService,
    private readonly files: FileStorageService,
    private readonly gallery: GalleryService,
    private readonly settings: SettingsService
  ) {}

  async findAll(user: TokenPayload) {
    assertBackupAccess(user);
    const backups = await this.prisma.backup.findMany({
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const space = this.space.summaries(backups);
    return backups.map((backup) => {
      const progress = this.runner.live(backup);
      return {
        ...backupResponse(backup, progress?.waiting),
        ...progress?.checkpoint,
        ...(backup.direction === 'incoming' && { space: space(backup) }),
      };
    });
  }

  async updateReserve(reserveMiB: number, user: TokenPayload) {
    assertBackupAccess(user);
    return this.space.update(reserveMiB);
  }

  previewSpace(key: string, user: TokenPayload) {
    assertBackupAccess(user);
    const source = sanitizeServerKey(key);
    if (!source) throw Err.BadRequest('api.backupsServerKeyRequired');
    return this.space.preview(source);
  }

  allowance(id: string, allowanceMiB: number | null, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const backup = await this.get(id);
      if (backup.direction !== 'incoming' || backup.unlinked) throw Err.Forbidden('api.backupsManageUnauthorized');
      return this.space.approve(backup.sourceServerKey, allowanceMiB, async (limit) => {
        await this.prisma.backup.update({
          where: { id },
          data: { allowanceMiB: limit, shortfallBytes: null, lastError: null, updatedAt: backup.updatedAt },
        });
        return { allowanceMiB: limit };
      });
    });
  }

  recount(id: string, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async (signal) => {
      const current = await this.get(id);
      if (current.direction !== 'incoming') throw Err.Forbidden('api.backupsManageUnauthorized');
      if (receivingSnapshot(current)) throw Err.Conflict('api.backupsAlreadyRunning');
      try {
        return await this.backupStorage.recount(await recoverPublication(this.prisma, current), signal);
      } catch {
        throw Err.ServiceUnavailable('api.backup.spaceUnavailable');
      }
    });
  }

  private async get(id: string) {
    const backup = await this.prisma.backup.findUnique({ where: { id } });
    if (!backup) throw Err.NotFound('api.backupsErrorNotFound');
    return backup;
  }

  async create(direction: 'incoming' | 'outgoing', dto: CreateIncomingBackupRequest, user: TokenPayload) {
    assertBackupAccess(user);
    const config = backupConfig(dto);
    const incoming = direction === 'incoming';
    const pairId = incoming ? dto.pairId : randomUUID();
    if (!pairId || !/^[a-f0-9-]{36}$/.test(pairId) || (incoming ? !dto.publicKey : dto.pairId || dto.publicKey))
      throw Err.BadRequest('api.backup.peer');
    const data = {
      ...config,
      direction,
      pairId,
      ...createBackupKeys(pairId),
      peerKey: incoming ? dto.publicKey! : null,
      createdById: user.sub,
    };
    if (incoming) {
      // A lost response must not rotate either key or allocate a second directory.
      const current = await this.prisma.backup.findUnique({ where: { pairId } });
      if (current) {
        if (
          current.direction === 'incoming' &&
          !current.unlinked &&
          current.peerKey === data.peerKey &&
          approval(current) === approval({ ...current, ...config })
        )
          return backupResponse(current);
        throw Err.Conflict('api.backupsDuplicatePair');
      }
      pairKey(data);
    }
    try {
      const create = (allowanceMiB: number | null) => this.prisma.backup.create({ data: { ...data, allowanceMiB } });
      return backupResponse(
        incoming ? await this.space.approve(config.sourceServerKey, dto.allowanceMiB, create) : await create(null)
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw Err.Conflict('api.backupsDuplicatePair');
      throw error;
    }
  }

  async update(id: string, dto: UpdateBackupRequest, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async (signal) => {
      const current = await this.get(id);
      if (current.running || this.runner.restores.has(id)) throw Err.Conflict('api.backupsAlreadyRunning');
      if (current.unlinked) throw Err.Conflict('api.backup.pending');
      const options = backupOptions(dto, current);
      const incoming = current.direction === 'incoming';
      if (dto.publicKey && (incoming || (current.peerKey && current.peerKey !== dto.publicKey)))
        throw Err.Conflict('api.backup.peer');
      const peerKey = current.peerKey ?? dto.publicKey;
      if (!peerKey) throw Err.Conflict('api.backup.pending');

      // The receiver approves first. Pending edits block traffic with the old settings.
      // Confirmation is idempotent if either side lost the last response.
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!incoming) {
        const call = peerCall({ ...current, ...options, peerKey }, signal);
        await call('confirm', { timeZone });
      }
      const restart = options.schedule !== current.schedule || options.active !== current.active;
      // Failed attempts and edits to retention must not postpone a missed schedule.
      const started = restart ? null : current.scheduleStartedAt;
      const updated = await this.prisma.backup.update({
        where: { id },
        data: {
          ...options,
          peerKey,
          pending: incoming,
          ...(!incoming && options.entireLibrary && !current.recoveryStartedAt && { recoveryStartedAt: new Date() }),
          scheduleStartedAt: incoming ? started : (started ?? new Date()),
          scheduleTimeZone: incoming ? current.scheduleTimeZone : timeZone,
          ...(restart && { retryCount: 0 }),
          nextRunAt: !incoming && options.active ? (!restart && current.nextRunAt) || nextRun(options.schedule) : null,
        },
      });
      return backupResponse(updated);
    });
  }

  async stop(id: string, user: TokenPayload) {
    assertBackupAccess(user);
    if ((await this.get(id)).direction !== 'outgoing') throw Err.Forbidden('api.backupsManageUnauthorized');
    return this.runner.exclusive(
      id,
      async () => {
        await this.prisma.backup.deleteMany({ where: { id, direction: 'outgoing' } });
        return { unlinked: true };
      },
      true
    );
  }

  async freeze(id: string, frozen: boolean, user: TokenPayload) {
    assertBackupAccess(user);
    if ((await this.get(id)).direction !== 'incoming') throw Err.Forbidden('api.backupsManageUnauthorized');
    return this.runner.exclusive(
      id,
      async () => {
        // Revoke and protect in one write, even if the storage mount is offline.
        // Lifting protection never restores the old keys or schedule.
        await this.prisma.backup.updateMany({
          where: { id, direction: 'incoming', frozen: !frozen },
          data: { frozen, ...(frozen && unlink) },
        });
        if (frozen) {
          clearTimeout(this.runner.restores.get(id));
          this.runner.restores.delete(id);
          await forgetSnapshot(id);
        }
        return { frozen };
      },
      frozen
    );
  }

  async remove(id: string, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const backup = await this.prisma.backup.findUnique({ where: { id } });
      if (backup?.running || this.runner.restores.has(id)) throw Err.Conflict('api.backupsAlreadyRunning');
      if (backup?.direction === 'outgoing') await this.prisma.backup.delete({ where: { id } });
      if (backup?.direction === 'incoming' && !backup.unlinked) {
        await this.prisma.backup.update({
          where: { id },
          data: unlink,
        });
      }
      return { unlinked: true };
    });
  }

  private async holdPlan(id: string, days: number) {
    const backup = await this.get(id);
    if (backup.direction !== 'incoming') throw Err.Forbidden('api.backupsManageUnauthorized');
    if (backup.pendingDeletion) throw Err.Conflict('api.backup.changed');
    if (backup.frozen && days < backup.holdDays) throw Err.Conflict('api.backup.frozen');
    return backup;
  }

  async previewHold(id: string, days: number, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => previewHold(await this.holdPlan(id, days), days));
  }

  async updateHold(id: string, { holdDays, revision }: BackupHoldRequest, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const backup = await this.holdPlan(id, holdDays);
      if (holdDays < backup.holdDays && !revision) throw Err.Conflict('api.backup.changed');
      if (revision && revision !== (await previewHold(backup, holdDays)).revision)
        throw Err.Conflict('api.backup.changed');
      // Local protection must not invalidate an active transfer. Publication reads
      // the current policy from the row returned by recordPublication.
      await this.prisma.backup.update({ where: { id }, data: { holdDays, updatedAt: backup.updatedAt } });
      return { holdDays };
    });
  }

  async setSnapshotPin(id: string, snapshot: string, pinned: boolean, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const backup = await this.get(id);
      if (backup.direction !== 'incoming') throw Err.Forbidden('api.backupsManageUnauthorized');
      if (backup.pendingDeletion === 'all' || backup.pendingDeletion === snapshot)
        throw Err.Conflict('api.backup.changed');
      const key = { backupId: id, snapshot };
      if (backup.frozen && !pinned) throw Err.Conflict('api.backup.frozen');
      if (pinned) {
        snapshotDirectory(backup, snapshot);
        await this.prisma.backupPin.upsert({ where: { backupId_snapshot: key }, create: key, update: {} });
      } else {
        if (!snapshotDate(snapshot)) throw invalidPath();
        await this.prisma.backupPin.deleteMany({ where: key });
      }
      return { pinned };
    });
  }

  async deleteData(id: string, dto: DeleteBackupDataRequest, user: TokenPayload, snapshot?: string) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const current = await this.prisma.backup.findUnique({ where: { id } });
      if (!current) return { deleted: true };
      const backup = current.direction === 'incoming' ? await recoverPublication(this.prisma, current) : current;
      if (backup.direction !== 'incoming') throw Err.Forbidden('api.backupsManageUnauthorized');
      if (backup.running || receivingSnapshot(backup) || this.runner.restores.has(id))
        throw Err.Conflict('api.backupsAlreadyRunning');
      try {
        await this.backupStorage.deleteData(backup, dto, snapshot);
      } catch (error) {
        if (error instanceof BadRequestException || error instanceof ConflictException) throw error;
        throw Err.ServiceUnavailable('api.backup.cleanupFailed');
      }
      return { deleted: true };
    });
  }

  async trigger(id: string, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.exclusive(id, async () => {
      const backup = await this.get(id);
      assertConfirmed(backup);
      if (!backup.running && backup.pendingPublication) throw Err.ServiceUnavailable('api.backup.peer');
      return backupResponse((await this.runner.start(id))!);
    });
  }

  async browse(id: string, dto: BrowseBackupRequest, user: TokenPayload) {
    assertBackupAccess(user);
    const backup = await this.get(id);
    if (backup.direction === 'incoming') {
      if (!dto.snapshot) {
        const snapshots = await snapshotInventory(this.prisma, backup);
        const dates = snapshots.map(publicSnapshot);
        await this.refreshCoverage(backup, dates);
        return {
          snapshots: dates,
          entries: [],
          revision: snapshotRevision(backup, snapshots),
          pendingDeletion: backup.pendingDeletion,
        };
      }
      const local: BackupCall = <T>(op: string, data: unknown) => receiveRestore(backup, op, data) as Promise<T>;
      return browseSnapshots(local, dto);
    }
    return this.runner.interactive(id, async (signal) => {
      const current = await this.get(id);
      assertConfirmed(current);
      const result = await browseSnapshots(peerCall(current, signal), dto);
      if (!dto.snapshot) await this.refreshCoverage(current, result.snapshots);
      return result;
    });
  }

  // Browsing can reveal damage or an intentional deletion since the last
  // receipt. Reuse that inventory, keeping polling free of storage reads.
  private async refreshCoverage(backup: Backup, dates: BackupSnapshot[]) {
    if (!backup.recoveryStartedAt || backup.pendingPublication) return;
    const latest = dates.find((item) => !item.damage && item.coverage === 'complete');
    const publishedAt = latest && !latest.damage ? latest.publishedAt : undefined;
    if (publishedAt === backup.lastCompletePublishedAt?.toISOString()) return;
    await this.prisma.backup.updateMany({
      where: { id: backup.id, updatedAt: backup.updatedAt },
      data: {
        lastCompleteAt: latest?.createdAt ? new Date(latest.createdAt) : null,
        lastCompletePublishedAt: publishedAt ? new Date(publishedAt) : null,
        // The pair's approval and any live transfer are unchanged.
        updatedAt: backup.updatedAt,
      },
    });
  }

  async restore(id: string, dto: RestoreBackupRequest, user: TokenPayload) {
    assertBackupAccess(user);
    return this.runner.interactive(id, async (signal) => {
      const backup = await this.get(id);
      assertConfirmed(backup);
      let photos = false;
      const call = peerCall(backup, signal);
      await call('restore.begin', {});
      try {
        return await restoreBackup(this.prisma, call, dto, (kind, shelfId, size) => {
          if (kind === 'files') this.files.change(shelfId, { count: 1, bytes: size });
          else photos = true;
        });
      } finally {
        await call('restore.end', {}).catch(() => undefined);
        if (photos && this.gallery.getScanStatus().status !== 'running') this.gallery.scan(user.sub);
      }
    });
  }

  async peer(req: Request, res: Response) {
    this.settings.assertServerAvailable('admin');
    const pairId = req.get('x-backup-pair');
    if (!pairId || !/^[a-f0-9-]{36}$/.test(pairId)) throw Err.Forbidden('api.backup.peer');
    const pair = await this.prisma.backup.findUnique({ where: { pairId }, select: { id: true } });
    if (!pair) throw Err.Forbidden('api.backup.peer');
    return this.runner.exclusive(pair.id, async (signal) => {
      // A stalled request body must not hold the pair lock during isolation.
      signal.addEventListener('abort', () => req.destroy(), { once: true });
      const current = await this.get(pair.id);
      return receivePeer(this.prisma, current, req, res, async (op, data, bytes) => {
        signal.throwIfAborted();
        const backup = await recoverPublication(this.prisma, current);
        if (op === 'confirm') {
          if (!isRecord(data) || typeof data.timeZone !== 'string') throw Err.Forbidden('api.backup.peer');
          nextRun(backup.schedule, new Date(), data.timeZone);
          if (backup.pending || backup.scheduleTimeZone !== data.timeZone)
            await this.prisma.backup.update({
              where: pair,
              data: {
                pending: false,
                ...(backup.entireLibrary && !backup.recoveryStartedAt && { recoveryStartedAt: new Date() }),
                scheduleStartedAt: backup.scheduleStartedAt ?? new Date(),
                scheduleTimeZone: data.timeZone,
              },
            });
          return { confirmed: true };
        }
        if (op === 'restore.begin') {
          if (this.runner.restores.has(pair.id)) throw Err.Conflict('api.backupsAlreadyRunning');
          const expiry = setTimeout(() => this.runner.restores.delete(pair.id), 30 * 60_000).unref();
          this.runner.restores.set(pair.id, expiry);
          return { started: true };
        }
        if (op === 'restore.end') {
          clearTimeout(this.runner.restores.get(pair.id));
          this.runner.restores.delete(pair.id);
          return { finished: true };
        }
        if (op.startsWith('restore.')) {
          if (op === 'restore.entries' || op === 'restore.chunk') {
            const expiry = this.runner.restores.get(pair.id);
            if (!expiry) throw Err.Conflict('api.backup.interrupted');
            expiry.refresh();
            await refreshDuringRestore(backup);
          }
          if (op === 'restore.list') {
            const dates = (await snapshotInventory(this.prisma, backup)).map(publicSnapshot);
            await this.refreshCoverage(backup, dates);
            return dates;
          }
          return this.runner.receiver.run(signal, () => receiveRestore(backup, op, data), true);
        }
        if (op !== 'ready' && !op.startsWith('snapshot.')) throw Err.Forbidden('api.backup.peer');
        if (this.runner.restores.has(pair.id)) throw Err.Conflict('api.backupsAlreadyRunning');

        const receive = async () => {
          try {
            if (op === 'ready') {
              using _space = await this.admit(backup);
              return { ready: true };
            }
            const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
            return await this.runner.receiver.run(deadline, () =>
              receiveSnapshot(this.prisma, backup, op, data, bytes, deadline, () => this.admit(backup))
            );
          } catch (error) {
            if (error instanceof BackupPeerError && error.shortfallBytes)
              await this.prisma.backup.update({
                where: pair,
                data: { lastError: error.reason, shortfallBytes: error.shortfallBytes, updatedAt: backup.updatedAt },
              });
            if (isRecord(error) && (error.code === 'ENOSPC' || error.code === 'EDQUOT'))
              throw new BackupPeerError('api.backup.lowSpace');
            throw error;
          }
        };
        return op === 'snapshot.commit' ? this.backupStorage.change(receive) : receive();
      });
    });
  }

  private async admit(backup: Backup) {
    if (backup.pendingWrite || backup.reservedBytes) await reconcileWrite(this.prisma, backup);
    return this.space.acquire(backup);
  }
}
