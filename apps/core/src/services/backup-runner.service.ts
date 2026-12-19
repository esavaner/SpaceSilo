import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { readApiMessage, type ApiMessageKey, type Backup } from '@repo/shared/server';
import { mkdir, mkdtempDisposable, opendir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NOTE_SNAPSHOT_SELECT } from './notes.service';
import { NotificationsService } from './notifications.service';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { nextRun, backupStats } from '@/common/backup-config';
import { peerCall } from '@/common/backup-peer';
import { cleanupInterruptedRestores } from '@/common/backup-restore';
import { runSnapshot } from '@/common/backup-snapshots';
import { environment } from '@/common/env.validation';

const pollInterval = 30_000;
const maxDuration = 24 * 60 * 60_000;

@Injectable()
export class BackupRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupRunner.name);
  private readonly jobs = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private timer?: NodeJS.Timeout;
  private polling = false;
  private closing = false;
  private readonly busy = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService
  ) {}

  async onModuleInit() {
    await cleanupInterruptedRestores().catch(() => this.logger.warn('Could not clean interrupted backup restores.'));
    await this.cleanupNoteExports().catch(() => this.logger.warn('Could not clean interrupted backup exports.'));
    await this.poll();
    this.timer = setInterval(() => void this.poll(), pollInterval);
  }

  private async cleanupNoteExports() {
    const root = join(environment.appDataPath, 'backup-exports');
    let directory;
    try {
      directory = await opendir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for await (const entry of directory) {
      if (entry.isDirectory() && /^notes-[a-zA-Z0-9]{6}$/.test(entry.name))
        await rm(join(root, entry.name), { recursive: true, force: true });
    }
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.timer);
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done));
  }

  async exclusive<T>(id: string, operation: () => Promise<T>) {
    if (this.busy.has(id)) throw Err.Conflict('api.backupsAlreadyRunning');
    this.busy.add(id);
    try {
      return await operation();
    } finally {
      this.busy.delete(id);
    }
  }

  async poll() {
    if (this.polling || this.closing) return;
    this.polling = true;
    try {
      await this.prisma.backupNonce.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      // One core per database. A durable claim without a local worker survived a crash.
      const claimed = await this.prisma.backup.findMany({ where: { direction: 'outgoing', running: true } });
      for (const backup of claimed) {
        const job = this.jobs.get(backup.id);
        const overdue = Date.now() - (backup.lastStartedAt?.getTime() ?? 0) >= maxDuration;
        if (!job && !this.busy.has(backup.id)) await this.fail(backup, 'api.backup.interrupted');
        else if (job && overdue) job.abort.abort();
      }
      const due = await this.prisma.backup.findMany({
        where: { direction: 'outgoing', active: true, pending: false, running: false, nextRunAt: { lte: new Date() } },
        select: { id: true },
        orderBy: { nextRunAt: 'asc' },
      });
      for (const { id } of due) {
        if (this.closing) break;
        if (!this.busy.has(id)) await this.exclusive(id, () => this.start(id, true));
      }
    } catch {
      this.logger.warn('Backup scheduler unavailable. Will retry on the next poll.');
    } finally {
      this.polling = false;
    }
  }

  async start(id: string, scheduled = false) {
    if (this.closing) throw Err.ServiceUnavailable('api.backup.interrupted');
    const started = new Date();
    const [backup] = await this.prisma.backup.updateManyAndReturn({
      where: {
        id,
        direction: 'outgoing',
        running: false,
        pending: false,
        unlinked: false,
        ...(scheduled && { active: true, nextRunAt: { lte: started } }),
      },
      data: { running: true, lastRunAt: started, lastStartedAt: started, lastError: null },
    });
    if (!backup) {
      if (!scheduled) throw Err.Conflict('api.backupsAlreadyRunning');
      return;
    }
    const abort = new AbortController();
    const done = this.execute(backup, abort.signal)
      .catch(() => this.logger.warn('Could not record backup outcome. The scheduler will recover the claim.'))
      .finally(() => {
        if (this.jobs.get(id)?.abort === abort) this.jobs.delete(id);
      });
    this.jobs.set(id, { abort, done });
    return backup;
  }

  private async execute(backup: Backup, signal: AbortSignal) {
    try {
      const stats = backupStats(await this.transfer(backup, signal));
      signal.throwIfAborted();
      const finishedAt = new Date();
      const saved = await this.prisma.backup.updateMany({
        where: { id: backup.id, running: true, lastStartedAt: backup.lastStartedAt },
        data: {
          runCount: { increment: 1 },
          running: false,
          lastFinishedAt: finishedAt,
          lastSuccessAt: finishedAt,
          nextRunAt: backup.active ? nextRun(backup.schedule) : null,
          lastError: null,
          lastStats: stats,
        },
      });
      if (saved.count) await this.notifyAdmins(backup, finishedAt, { count: stats.totalCount });
    } catch (error) {
      const reason = error instanceof HttpException ? readApiMessage(error.getResponse())?.message : undefined;
      await this.fail(
        backup,
        signal.aborted
          ? this.closing
            ? 'api.backup.interrupted'
            : 'api.backup.timeout'
          : (reason ?? 'api.backup.syncFailed')
      );
    }
  }

  private async transfer(backup: Backup, signal: AbortSignal) {
    const call = peerCall(backup, signal);
    await call('ready', {});
    if (!backup.copyNotes) return runSnapshot(backup, undefined, call, signal);

    const root = join(environment.appDataPath, 'backup-exports');
    await mkdir(root, { recursive: true, mode: 0o700 });
    await using notes = await mkdtempDisposable(join(root, 'notes-'));
    const data = join(notes.path, 'data');
    await mkdir(data);
    let cursor: string | undefined;
    let noteCount = 0;
    for (;;) {
      signal.throwIfAborted();
      const page = await this.prisma.note.findMany({
        where: { deletedAt: null, ...(cursor && { id: { gt: cursor } }) },
        orderBy: { id: 'asc' },
        take: 100,
        select: NOTE_SNAPSHOT_SELECT,
      });
      if (!page.length) break;
      for (const note of page) {
        if (!/^[\w-]+$/.test(note.id)) throw Err.BadRequest('api.filesInvalidPath');
        await writeFile(join(data, note.id + '.json'), JSON.stringify(note, null, 2), { flag: 'wx', signal });
      }
      noteCount += page.length;
      cursor = page.at(-1)!.id;
    }
    await writeFile(join(notes.path, 'manifest.json'), JSON.stringify({ exportedAt: new Date(), noteCount }, null, 2));
    return await runSnapshot(backup, notes.path, call, signal);
  }

  private async fail(backup: Backup, error: ApiMessageKey) {
    const finishedAt = new Date();
    const saved = await this.prisma.backup.updateMany({
      where: { id: backup.id, running: true, lastStartedAt: backup.lastStartedAt },
      data: {
        running: false,
        lastFinishedAt: finishedAt,
        lastError: error,
        nextRunAt: backup.active ? nextRun(backup.schedule) : null,
      },
    });
    if (saved.count) await this.notifyAdmins(backup, finishedAt, { error });
  }

  private async notifyAdmins(backup: Backup, finishedAt: Date, result: { count: number } | { error: ApiMessageKey }) {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: 'admin', disabledAt: null, deletedAt: null },
        select: { id: true },
      });
      const start = (backup.lastStartedAt ?? finishedAt).getTime();
      await Promise.all(
        admins.map(({ id }) =>
          this.notifications.record(id, backup.id + ':' + start, {
            kind: 'backup',
            destination: backup.destinationServerLabel.slice(0, 100),
            durationMs: Math.max(0, finishedAt.getTime() - start),
            ...result,
          })
        )
      );
    } catch {
      this.logger.warn('Could not save backup notification');
    }
  }
}
