import { HttpException, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { isRecord, readApiMessage, type ApiMessageKey, type DrivePreview, type DriveStatus } from '@repo/shared/common';
import type { BackupDrive } from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { snapshotDate } from '@/common/backup-snapshot-store';
import {
  DriveMount,
  driveSpace,
  initializeDrive,
  inspectDrive,
  invalidDrive,
  probeDrive,
  revisionOf,
} from '@/common/drive-mount';
import {
  cleanDrive,
  cleanupPlan,
  estimateDrive,
  saveDrive,
  withDriveCapture,
  driveHistory,
} from '@/common/drive-snapshot';
import { PrismaService } from '@/common/prisma.service';
import { reserve } from '@/common/utils';
import { SettingsService } from './settings.service';

function failure(error: unknown): ApiMessageKey {
  if (isRecord(error) && ['ENOSPC', 'EDQUOT'].includes(String(error.code))) return 'api.backup.lowSpace';
  if (error instanceof HttpException) {
    const key = readApiMessage(error.getResponse())?.message;
    if (key) return key;
  }
  return 'api.backup.driveInvalid';
}

const lastSaved = (row?: BackupDrive | null) => (row?.lastSnapshot ? snapshotDate(row.lastSnapshot) : null);

@Injectable()
export class DriveService implements OnModuleInit, OnModuleDestroy {
  private readonly busy = new Set<string>();
  private readonly abort = new AbortController();
  private preview?: DrivePreview;
  private work?: Promise<void>;

  constructor(
    private readonly db: PrismaService,
    private readonly disk: DriveMount,
    private readonly settings: SettingsService
  ) {}

  async onModuleInit() {
    await this.db.backupDrive.updateMany({
      where: { running: true },
      data: { running: false, error: 'api.backup.interrupted' },
    });
  }

  async onModuleDestroy() {
    this.abort.abort();
    await this.work;
  }

  private lock() {
    if (this.work) throw Err.Conflict('api.backupsAlreadyRunning');
    return reserve(this.busy, 'drive', 'api.backupsAlreadyRunning');
  }

  private async target(handles: AsyncDisposableStack) {
    const mount = await this.disk.open(handles);
    if (mount.mode !== 'rw') throw Err.Conflict('api.backup.driveReadOnly');
    const archive = await inspectDrive(mount);
    if (!archive) return { mount, revision: revisionOf(mount.instance) };
    const row = await this.db.backupDrive.findUnique({ where: { id: archive.id } });
    if (!row || row.identity !== archive.identity) throw invalidDrive();
    return { mount, archive, row, revision: revisionOf(mount.instance, archive.identity, row.updatedAt) };
  }

  async status(): Promise<DriveStatus> {
    if (this.work) return { state: 'running', lastSaved: null, error: null };
    using _lock = this.lock();
    await using handles = new AsyncDisposableStack();
    try {
      const { mount, revision, row } = await this.target(handles);
      return {
        state: row ? 'ready' : 'new',
        revision,
        driveId: row?.id,
        availableBytes: await driveSpace(mount.root),
        lastSaved: lastSaved(row),
        error: row?.running ? 'api.backup.interrupted' : (readApiMessage(row?.error)?.message ?? null),
      };
    } catch (error) {
      const previous = await this.db.backupDrive.findFirst({ orderBy: { updatedAt: 'desc' } });
      const key = failure(error);
      return {
        state: 'offline',
        driveId: previous?.id,
        lastSaved: lastSaved(previous),
        error: key === 'api.backup.driveMissing' ? null : key,
      };
    }
  }

  async register(revision: string) {
    using _lock = this.lock();
    await using handles = new AsyncDisposableStack();
    const target = await this.target(handles);
    if (target.row || target.revision !== revision) throw invalidDrive();
    await driveSpace(target.mount.root, 65536);
    const { id, identity } = await initializeDrive(target.mount, this.disk);
    await this.db.backupDrive.create({ data: { id, identity } });
  }

  private async registered(handles: AsyncDisposableStack) {
    const { mount, archive, row, revision } = await this.target(handles);
    if (!archive || !row) throw invalidDrive();
    return { mount, archive, row, revision };
  }

  async estimate(): Promise<DrivePreview> {
    using _lock = this.lock();
    await using handles = new AsyncDisposableStack();
    const { mount, archive, revision } = await this.registered(handles);
    const { latest } = await driveHistory(archive);
    const { signal } = this.abort;
    const estimate = await withDriveCapture(this.db, signal, (capture) =>
      estimateDrive(archive, latest?.snapshot, capture, signal)
    );
    await mount.check();
    this.preview = {
      revision: revisionOf(revision, latest),
      ...estimate,
      previous: latest?.publishedAt ?? null,
      availableBytes: await driveSpace(mount.root),
    };
    return this.preview;
  }

  async run(revision: string) {
    using _lock = this.lock();
    await using handles = new AsyncDisposableStack();
    const { mount, archive, revision: current } = await this.registered(handles);
    const { latest } = await driveHistory(archive);
    if (!this.preview || revision !== this.preview.revision || revision !== revisionOf(current, latest))
      throw Err.Conflict('api.backup.changed');
    await driveSpace(mount.root, this.preview.newBytes + 65536);
    await mount.check();
    await probeDrive(archive.driveRoot);
    const where = { id: archive.id };
    await this.db.backupDrive.update({ where, data: { running: true, error: null } });
    this.preview = undefined;
    // Transfer ownership of the pinned mount to the server task. Persist success
    // only after the capture, all file descriptors and the mount have closed.
    const save = async (lease: AsyncDisposableStack) => {
      await using _held = lease;
      const { signal } = this.abort;
      return await withDriveCapture(this.db, signal, (capture) =>
        saveDrive(archive, latest?.snapshot, capture, signal, {
          disk: this.disk,
          mount,
          sourceServerLabel: this.settings.getServerState().serverName,
        })
      );
    };
    this.work = save(handles.move())
      .catch((error) => ({ error: failure(error) }))
      .then(async (data) => {
        await this.db.backupDrive.update({ where, data: { ...data, running: false } });
      })
      .catch(() => Logger.error('Could not persist removable drive backup status.'))
      .finally(() => {
        this.work = undefined;
      });
  }

  async cleanup(confirm?: string) {
    using _lock = this.lock();
    await using handles = new AsyncDisposableStack();
    const { mount, archive, revision } = await this.registered(handles);
    const plan = await cleanupPlan(archive, revision);
    if (confirm === undefined) return plan.preview;
    if (confirm !== plan.preview.revision) throw Err.Conflict('api.backup.changed');
    this.preview = undefined;
    await cleanDrive(archive, this.disk, mount, plan);
  }
}
