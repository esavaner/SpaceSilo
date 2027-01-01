import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DAY_MS, readApiMessage, type ApiMessageKey } from '@repo/shared/common';
import { NOTE_SNAPSHOT_SELECT, type Backup, type BackupWarning } from '@repo/shared/server';
import { mkdir, mkdtempDisposable, opendir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NotificationsService } from './notifications.service';
import { BackupStorageService } from './backup-storage.service';
import { BackupSpaceService } from './backup-space.service';
import { PrismaService } from '@/common/prisma.service';
import { Err, invalidPath } from '@/common/api-message';
import { backupOverdue, nextRun } from '@/common/backup-config';
import { peerCall } from '@/common/backup-peer';
import { cleanupInterruptedRestores } from '@/common/backup-restore';
import { runSnapshot, snapshotReceipt } from '@/common/backup-snapshots';
import { cleanupSnapshot, receivingSnapshot, recoverPublication } from '@/common/backup-snapshot-receiver';
import { snapshotDate } from '@/common/backup-snapshot-store';
import { environment } from '@/common/env.validation';
import { ignoreMissing, reserve } from '@/common/utils';

const pollInterval = 30_000;
const cleanupInterval = 60 * 60_000;
const cleanupBatch = 16;

@Injectable()
export class BackupRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupRunner.name);
  private readonly exportsRoot = join(environment.appDataPath, 'backup-exports');
  private readonly jobs = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private timer?: NodeJS.Timeout;
  private polling = false;
  private closing = false;
  private nextCleanup = 0;
  private cleanupCursor?: string;
  private cleaning?: { id: string; done: Promise<void> };
  private readonly busy = new Set<string>();
  // Keep the reservation between restore chunks, including during cleanup retries.
  readonly restores = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly space: BackupSpaceService,
    private readonly storage: BackupStorageService
  ) {}

  async onModuleInit() {
    await this.space.initialize();
    await cleanupInterruptedRestores().catch(() => this.logger.warn('Could not clean interrupted backup restores.'));
    await this.cleanupNoteExports().catch(() => this.logger.warn('Could not clean interrupted backup exports.'));
    await this.poll();
    this.timer = setInterval(() => void this.poll(), pollInterval);
  }

  private async cleanupNoteExports() {
    const directory = await opendir(this.exportsRoot).catch(ignoreMissing);
    if (!directory) return;
    for await (const entry of directory) {
      if (entry.isDirectory() && /^notes-[a-zA-Z0-9]{6}$/.test(entry.name))
        await rm(join(this.exportsRoot, entry.name), { recursive: true, force: true });
    }
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.timer);
    for (const job of this.jobs.values()) job.abort.abort();
    await this.cleaning?.done;
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done));
  }

  async exclusive<T>(id: string, operation: () => Promise<T>) {
    // Let a new request wait out a small maintenance batch instead of failing
    // a signed peer call with a busy response.
    if (this.cleaning?.id === id) await this.cleaning.done;
    using _claim = reserve(this.busy, id, 'api.backupsAlreadyRunning');
    return await operation();
  }

  private async cleanupTransfers() {
    if (Date.now() < this.nextCleanup) return;
    this.nextCleanup = Date.now() + cleanupInterval;
    const pairs = await this.prisma.backup.findMany({
      where: { direction: 'incoming', unlinked: false, id: { gt: this.cleanupCursor } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: cleanupBatch,
    });
    this.cleanupCursor = pairs.length === cleanupBatch ? pairs.at(-1)?.id : undefined;
    for (const { id } of pairs) {
      if (this.closing) break;
      if (this.busy.has(id) || this.restores.has(id)) continue;
      const done = this.exclusive(id, async () => {
        const current = await this.prisma.backup.findUnique({ where: { id } });
        if (
          !current ||
          current.unlinked ||
          current.running ||
          current.pendingDeletion ||
          current.pendingPublication ||
          receivingSnapshot(current)
        )
          return;
        await this.storage.cleanupTransfers(id);
      }).catch(() => this.logger.warn('Could not clean abandoned backup transfers. Will retry later.'));
      this.cleaning = { id, done };
      await done;
      this.cleaning = undefined;
    }
  }

  private async checkHealth() {
    const pairs = await this.prisma.backup.findMany({
      where: { unlinked: false },
      select: {
        id: true,
        direction: true,
        active: true,
        pending: true,
        unlinked: true,
        schedule: true,
        scheduleStartedAt: true,
        scheduleTimeZone: true,
        lastSuccessAt: true,
        createdAt: true,
        sourceServerLabel: true,
        destinationServerLabel: true,
      },
    });
    const warnings = new Map<string, BackupWarning>();
    if (pairs.some((pair) => pair.direction === 'incoming')) {
      const { status } = await this.space.refresh();
      if (status !== 'ok' && pairs.some((pair) => pair.direction === 'incoming' && pair.active && !pair.pending))
        warnings.set('space', { kind: 'backupWarning', reason: status });
    }
    for (const pair of pairs) {
      if (backupOverdue(pair))
        warnings.set('overdue:' + pair.id, {
          kind: 'backupWarning',
          reason: 'overdue',
          source: pair.sourceServerLabel.slice(0, 100),
          destination: pair.destinationServerLabel.slice(0, 100),
        });
    }
    await this.notifications.syncBackupWarnings(warnings);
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
        const overdue = Date.now() - (backup.lastRunAt?.getTime() ?? 0) >= DAY_MS;
        if (!job && !this.busy.has(backup.id)) {
          if (backup.pendingPublication)
            this.launch(backup, (signal) => this.reconcile(backup, signal, 'api.backup.interrupted'));
          else await this.finish(backup, 'api.backup.interrupted');
        } else if (job && overdue) job.abort.abort();
      }
      const due = await this.prisma.backup.findMany({
        where: {
          direction: 'outgoing',
          active: true,
          pending: false,
          running: false,
          pendingPublication: null,
          nextRunAt: { lte: new Date() },
        },
        select: { id: true },
        orderBy: { nextRunAt: 'asc' },
      });
      for (const { id } of due) {
        if (this.closing) break;
        if (!this.busy.has(id)) await this.exclusive(id, () => this.start(id, true));
      }
      const retries = await this.prisma.backup.findMany({
        where: {
          running: false,
          pending: false,
          OR: [{ cleanupPending: true }, { pendingPublication: { not: null } }],
        },
        select: { id: true },
      });
      for (const { id } of retries) {
        if (this.closing || this.busy.has(id) || this.jobs.has(id) || this.restores.has(id)) continue;
        await this.exclusive(id, async () => {
          const current = await this.prisma.backup.findUniqueOrThrow({ where: { id } });
          if (current.pending || current.running) return;
          if (current.direction === 'outgoing') {
            if (current.pendingPublication)
              this.launch(current, (signal) => this.reconcile(current, signal, 'api.backup.timeout'));
            else if (current.cleanupPending && current.lastPublication)
              this.launch(current, (signal) => this.refreshCleanup(current, signal));
            return;
          }
          if (receivingSnapshot(current)) return;
          const backup = await recoverPublication(this.prisma, current);
          if (backup.cleanupPending) await this.storage.change(() => cleanupSnapshot(this.prisma, backup));
        }).catch(() => this.logger.warn('Could not recover backup publication. Will retry on the next poll.'));
      }
      await this.cleanupTransfers();
      await this.checkHealth();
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
        pendingPublication: null,
        pending: false,
        unlinked: false,
        ...(scheduled && { active: true, nextRunAt: { lte: started } }),
      },
      data: { running: true, lastRunAt: started, lastError: null },
    });
    if (!backup) {
      if (!scheduled) throw Err.Conflict('api.backupsAlreadyRunning');
      return;
    }
    this.launch(backup, (signal) => this.execute(backup, signal));
    return backup;
  }

  private launch({ id }: Backup, run: (signal: AbortSignal) => Promise<void>) {
    const abort = new AbortController();
    const done = run(abort.signal)
      .catch(() => this.logger.warn('Could not record backup outcome. The scheduler will recover the claim.'))
      .finally(() => {
        if (this.jobs.get(id)?.abort === abort) this.jobs.delete(id);
      });
    this.jobs.set(id, { abort, done });
  }

  private async refreshCleanup(backup: Backup, signal: AbortSignal) {
    const id = backup.lastPublication!.slice(-36);
    const status = await peerCall(backup, signal)('snapshot.status', { id });
    if (status === null || !snapshotReceipt(id, status).cleanupPending)
      await this.prisma.backup.updateMany({
        where: { id: backup.id, lastPublication: backup.lastPublication, running: false },
        data: { cleanupPending: false },
      });
  }

  private async reconcile(backup: Backup, signal: AbortSignal, failure: ApiMessageKey) {
    const id = backup.pendingPublication!;
    let status: unknown;
    try {
      status = await peerCall(backup, signal)('snapshot.status', { id });
    } catch {
      // Release an overdue claim so admins can edit or unlink an offline pair.
      // Preserve the run ID until the peer can answer, even across a restart.
      if (backup.running && Date.now() - backup.lastRunAt!.getTime() >= DAY_MS)
        await this.finish(backup, 'api.backup.timeout', true);
      return;
    }
    await this.finish(backup, status === null ? failure : snapshotReceipt(id, status));
  }

  private async execute(backup: Backup, signal: AbortSignal) {
    let result: ReturnType<typeof snapshotReceipt>;
    try {
      result = await this.transfer(backup, signal);
    } catch (error) {
      const reason = error instanceof HttpException ? readApiMessage(error.getResponse())?.message : undefined;
      const failure = signal.aborted
        ? this.closing
          ? 'api.backup.interrupted'
          : 'api.backup.timeout'
        : (reason ?? 'api.backup.syncFailed');
      if (backup.pendingPublication) return this.reconcile(backup, signal, failure);
      return this.finish(backup, failure);
    }
    await this.finish(backup, result);
  }

  private async transfer(backup: Backup, signal: AbortSignal) {
    const call = peerCall(backup, signal);
    await call('ready', {});
    const beforeCommit = async (id: string) => {
      await this.prisma.backup.update({
        where: { id: backup.id, running: true, lastRunAt: backup.lastRunAt },
        data: { pendingPublication: id },
      });
      backup.pendingPublication = id;
    };
    if (!backup.copyNotes) return runSnapshot(backup, undefined, call, signal, beforeCommit);

    await mkdir(this.exportsRoot, { recursive: true, mode: 0o700 });
    await using notes = await mkdtempDisposable(join(this.exportsRoot, 'notes-'));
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
        if (!/^[\w-]+$/.test(note.id)) throw invalidPath();
        await writeFile(join(data, note.id + '.json'), JSON.stringify(note, null, 2), { flag: 'wx', signal });
      }
      noteCount += page.length;
      cursor = page.at(-1)!.id;
    }
    await writeFile(join(notes.path, 'manifest.json'), JSON.stringify({ exportedAt: new Date(), noteCount }, null, 2));
    return await runSnapshot(backup, notes.path, call, signal, beforeCommit);
  }

  private async finish(
    backup: Backup,
    result: ReturnType<typeof snapshotReceipt> | ApiMessageKey,
    awaitingReceipt = false
  ) {
    const finishedAt = new Date();
    const saved = await this.prisma.backup.updateMany({
      where: {
        id: backup.id,
        running: backup.running,
        lastRunAt: backup.lastRunAt,
        pendingPublication: backup.pendingPublication,
      },
      data: {
        running: false,
        pendingPublication: awaitingReceipt ? backup.pendingPublication : null,
        ...(backup.running && { nextRunAt: backup.active ? nextRun(backup.schedule) : null }),
        ...(typeof result === 'string'
          ? { lastError: result }
          : {
              runCount: { increment: 1 },
              lastSuccessAt: new Date(snapshotDate(result.snapshot)!),
              lastError: null,
              lastStats: result.stats,
              lastPublication: result.snapshot,
              cleanupPending: result.cleanupPending,
            }),
      },
    });
    if (!saved.count) return;

    const start = (backup.lastRunAt ?? finishedAt).getTime();
    await this.notifications.recordAdminOutcome(backup.id + ':' + start, {
      kind: 'backup',
      destination: backup.destinationServerLabel.slice(0, 100),
      durationMs: Math.max(0, finishedAt.getTime() - start),
      ...(typeof result === 'string'
        ? { error: result }
        : { count: result.stats.totalCount, ...(result.cleanupPending && { cleanupPending: true }) }),
    });
  }
}
