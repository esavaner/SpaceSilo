import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isNonNegativeSafeInteger, isRecord, readApiMessage, type ApiMessageKey } from '@repo/shared/common';
import type { Backup, BackupWarning } from '@repo/shared/server';
import { mkdir, mkdtempDisposable, opendir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { NotificationsService } from './notifications.service';
import { BackupStorageService } from './backup-storage.service';
import { BackupSpaceService } from './backup-space.service';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { captureLibrary } from '@/common/backup-capture';
import { afterCapture, backupOverdue, nextRun, recoveryWarning, retryTime } from '@/common/backup-config';
import { peerCall, type BackupCall } from '@/common/backup-peer';
import { BackupProgress, BackupQueue, stallInterval, UploadLimit } from '@/common/backup-work';
import { cleanupInterruptedRestores } from '@/common/backup-restore';
import { runSnapshot, snapshotReceipt } from '@/common/backup-snapshots';
import { cleanupSnapshot, receivingSnapshot, recoverPublication } from '@/common/backup-snapshot-receiver';
import { snapshotDate } from '@/common/backup-snapshot-store';
import { reconcileWrite } from '@/common/backup-usage';
import { environment } from '@/common/env.validation';
import { ignoreMissing } from '@/common/utils';

const pollInterval = 30_000;
const cleanupInterval = 60 * 60_000;
const cleanupBatch = 16;
type Work = { abort: AbortController; done: Promise<void> };

@Injectable()
export class BackupRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupRunner.name);
  private readonly exportsRoot = join(environment.appDataPath, 'backup-exports');
  private readonly jobs = new Map<string, Work>();
  private readonly progress = new Map<string, BackupProgress>();
  private readonly requests = new Map<string, Promise<unknown>>();
  private readonly source = new BackupQueue(2);
  readonly receiver = new BackupQueue(2);
  private readonly upload = new UploadLimit(environment.backupUploadKiBps * 1024);
  private timer?: NodeJS.Timeout;
  private polling = false;
  private closing = false;
  private nextCleanup = 0;
  private cleanupCursor?: string;
  private cleaning?: { id: string; done: Promise<void> };
  private readonly busy = new Map<string, Work & { interrupt: boolean }>();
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

  live(backup: Backup) {
    const progress = this.progress.get(backup.id);
    return progress && backup.running ? progress : undefined;
  }

  // An interactive request reserves the pair before waiting for at most
  // the current peer request. The next upload waits for the reservation.
  interactive<T>(id: string, operation: (signal: AbortSignal) => Promise<T>) {
    return this.exclusive(id, async (signal) => {
      await this.requests.get(id)?.catch(() => undefined);
      signal.throwIfAborted();
      return operation(signal);
    });
  }

  async exclusive<T>(id: string, operation: (signal: AbortSignal) => Promise<T>, interrupt = false) {
    // Let a new request wait out a small maintenance batch instead of failing
    // a signed peer call with a busy response.
    if (!interrupt && this.cleaning?.id === id) await this.cleaning.done;
    const previous = this.busy.get(id);
    if (previous && !interrupt) throw Err.Conflict('api.backupsAlreadyRunning');
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const abort = new AbortController();
    this.busy.set(id, { abort, done, interrupt });
    try {
      if (interrupt) {
        // Reserve the next turn before aborting. No peer or poll can slip in
        // between the interrupted operation and durable revocation.
        previous?.abort.abort();
        const job = this.jobs.get(id);
        job?.abort.abort();
        await Promise.all([previous?.done, job?.done]);
      }
      return await operation(abort.signal);
    } finally {
      if (this.busy.get(id)?.abort === abort) this.busy.delete(id);
      resolve();
    }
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
        if (!current.pendingWrite) await this.storage.cleanupTransfers(current);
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
        lastCompleteAt: true,
        recoveryStartedAt: true,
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
      for (const reason of [backupOverdue(pair) && 'overdue', recoveryWarning(pair)] as const) {
        if (!reason) continue;
        warnings.set(reason + ':' + pair.id, {
          kind: 'backupWarning',
          reason,
          source: pair.sourceServerLabel.slice(0, 100),
          destination: pair.destinationServerLabel.slice(0, 100),
        });
      }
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
        const progress = this.live(backup);
        if (!job && !this.busy.has(backup.id)) {
          // A local stop may have removed the plan since the poll began.
          await this.exclusive(backup.id, async () => {
            const current = await this.prisma.backup.findUnique({ where: { id: backup.id } });
            if (!current?.running) return;
            if (current.pendingPublication)
              this.launch(current, (signal) => this.reconcile(current, signal, 'api.backup.interrupted'));
            else await this.finish(current, 'api.backup.interrupted');
          });
        } else if (job && progress?.stalled) job.abort.abort();
      }
      const due = await this.prisma.backup.findMany({
        where: {
          direction: 'outgoing',
          active: true,
          unlinked: false,
          pending: false,
          running: false,
          pendingPublication: null,
          nextRunAt: { lte: new Date(Date.now()) },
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
          OR: [
            { cleanupPending: true, frozen: false },
            { pendingPublication: { not: null } },
            { reservedBytes: { gt: 0 } },
          ],
        },
        select: { id: true },
      });
      for (const { id } of retries) {
        if (this.closing || this.busy.has(id) || this.jobs.has(id) || this.restores.has(id)) continue;
        await this.exclusive(id, async (signal) => {
          const current = await this.prisma.backup.findUnique({ where: { id } });
          if (!current || current.pending || current.running) return;
          if (current.direction === 'outgoing') {
            if (current.pendingPublication)
              this.launch(current, (signal) => this.reconcile(current, signal, 'api.backup.timeout'));
            else if (current.cleanupPending && current.lastPublication)
              this.launch(current, (signal) => this.refreshCleanup(current, signal));
            return;
          }
          if (receivingSnapshot(current)) return;
          const backup = await recoverPublication(this.prisma, await reconcileWrite(this.prisma, current));
          // A rename completed before a crash still counts while frozen.
          if (!backup.frozen && backup.cleanupPending)
            await this.storage.change(() => cleanupSnapshot(this.prisma, backup, signal));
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
    const started = new Date(Date.now());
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
      data: {
        running: true,
        lastRunAt: started,
        lastError: null,
        shortfallBytes: null,
        progressAt: started,
        processedBytes: 0,
        totalBytes: null,
        ...(!scheduled && { retryCount: 0 }),
      },
    });
    if (!backup) {
      if (!scheduled) throw Err.Conflict('api.backupsAlreadyRunning');
      return;
    }
    this.launch(backup, (signal) => this.execute(backup, signal));
    return backup;
  }

  private launch({ id }: Backup, run: (signal: AbortSignal) => Promise<void>) {
    // A stop can arrive while a manual or scheduled claim is being saved.
    if (this.busy.get(id)?.interrupt) return;
    // A new run can supersede an outstanding cleanup status request.
    this.jobs.get(id)?.abort.abort();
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
      const last = backup.progressAt ?? backup.lastRunAt;
      if (backup.running && Date.now() - (last?.getTime() ?? 0) >= stallInterval)
        await this.finish(backup, 'api.backup.timeout', true);
      return;
    }
    await this.finish(backup, status === null ? failure : snapshotReceipt(id, status));
  }

  private async execute(backup: Backup, signal: AbortSignal) {
    const progress = new BackupProgress(this.source, this.upload, signal, async () => {
      await this.prisma.backup.update({
        where: { id: backup.id, running: true, lastRunAt: backup.lastRunAt },
        data: progress.checkpoint,
      });
    });
    this.progress.set(backup.id, progress);
    let result: ReturnType<typeof snapshotReceipt>;
    try {
      result = await this.transfer(backup, signal, progress);
    } catch (error) {
      if (this.busy.get(backup.id)?.interrupt) return;
      const reason = error instanceof HttpException ? readApiMessage(error.getResponse())?.message : undefined;
      if (isRecord(error) && isNonNegativeSafeInteger(error.shortfallBytes))
        backup.shortfallBytes = error.shortfallBytes;
      const failure = signal.aborted
        ? this.closing
          ? 'api.backup.interrupted'
          : 'api.backup.timeout'
        : reason === 'api.file.sourceChanged'
          ? 'api.backup.captureChanged'
          : (reason ?? 'api.backup.syncFailed');
      if (backup.pendingPublication) return this.reconcile(backup, signal, failure);
      return this.finish(backup, failure);
    } finally {
      this.progress.delete(backup.id);
    }
    await this.finish(backup, result);
  }

  private async transfer(backup: Backup, signal: AbortSignal, progress: BackupProgress) {
    const send = peerCall(backup, signal);
    const call: BackupCall = async <T>(op: string, data: unknown, bytes?: Buffer) => {
      if (bytes?.length) await progress.wait(() => this.upload.pace(bytes.length, signal));
      while (this.busy.has(backup.id)) {
        signal.throwIfAborted();
        const reservation = this.busy.get(backup.id)!;
        await progress.wait(() => reservation.done);
      }
      signal.throwIfAborted();
      const request = send<T>(op, data, bytes);
      this.requests.set(backup.id, request);
      try {
        const result = await request;
        await progress.acknowledged();
        return result;
      } finally {
        this.requests.delete(backup.id);
      }
    };
    await call('ready', {});
    const beforeCommit = async (id: string) => {
      await this.prisma.backup.update({
        where: { id: backup.id, running: true, lastRunAt: backup.lastRunAt },
        data: { pendingPublication: id, ...progress.checkpoint },
      });
      backup.pendingPublication = id;
      backup.progressAt = new Date(progress.at);
    };
    await mkdir(this.exportsRoot, { recursive: true, mode: 0o700 });
    await using staging = await mkdtempDisposable(join(this.exportsRoot, 'notes-'));
    using capture = await progress.local(() =>
      captureLibrary(this.prisma, backup, staging.path, signal, {
        onProgress: () => {
          progress.at = Date.now();
        },
      })
    );
    return await runSnapshot(backup, capture.notes, call, signal, beforeCommit, capture, progress);
  }

  private async finish(
    backup: Backup,
    result: ReturnType<typeof snapshotReceipt> | ApiMessageKey,
    awaitingReceipt = false
  ) {
    const finishedAt = new Date(Date.now());
    const retry =
      backup.active &&
      !awaitingReceipt &&
      (result === 'api.backup.peer' ||
        result === 'api.backup.timeout' ||
        result === 'api.backup.interrupted' ||
        result === 'api.backup.captureChanged');
    const nextRunAt = !backup.active
      ? null
      : retry
        ? retryTime(backup.retryCount, finishedAt)
        : typeof result === 'string'
          ? nextRun(backup.schedule, finishedAt, backup.scheduleTimeZone ?? undefined)
          : afterCapture(backup, result.capturedAt, finishedAt);
    const saved = await this.prisma.backup.updateMany({
      where: {
        id: backup.id,
        running: backup.running,
        lastRunAt: backup.lastRunAt,
        pendingPublication: backup.pendingPublication,
      },
      data: {
        running: false,
        shortfallBytes: typeof result === 'string' ? backup.shortfallBytes : null,
        pendingPublication: awaitingReceipt ? backup.pendingPublication : null,
        ...this.live(backup)?.checkpoint,
        nextRunAt,
        retryCount: retry ? backup.retryCount + 1 : 0,
        ...(typeof result === 'string'
          ? { lastError: result }
          : {
              runCount: { increment: 1 },
              lastSuccessAt: new Date(snapshotDate(result.snapshot)!),
              lastCapturedAt: result.capturedAt,
              lastCompleteAt: result.completeAt,
              lastCompletePublishedAt: result.completePublishedAt,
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
        ? { error: result, ...(backup.shortfallBytes && { shortfallBytes: backup.shortfallBytes }) }
        : { count: result.stats.totalCount, ...(result.cleanupPending && { cleanupPending: true }) }),
    });
  }
}
