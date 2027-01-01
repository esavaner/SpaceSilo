import { HttpException, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  isRecord,
  readApiMessage,
  type RecoveryGallery,
  type RecoveryPhase,
  type RecoveryPoint,
  type RecoveryReview,
  type RecoveryStatus,
} from '@repo/shared/common';
import type { PrepareRecoveryRequest, Prisma, RecoveryJob, TokenPayload } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import { Err, invalidCopy } from '@/common/api-message';
import { serverUrl } from '@/common/backup-config';
import { createBackupKeys, signedCall } from '@/common/backup-peer';
import { snapshotDate } from '@/common/backup-snapshot-store';
import { PrismaService } from '@/common/prisma.service';
import { planRecovery } from '@/common/recovery-access';
import { indexRecovery, undoGallery } from '@/common/recovery-gallery';
import { importRecovery, undoImport } from '@/common/recovery-import';
import { recoveryPeer } from '@/common/recovery-point';
import { checkCapacity, recoveryVolumes, removeStaging, transferRecovery } from '@/common/recovery-transfer';
import { reserve } from '@/common/utils';
import { RecoveryGate } from './recovery-gate';
import { MediaService } from './media.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';
import { SettingsService } from './settings.service';

@Injectable()
export class RecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly busy = new Set<string>();
  private work?: { abort: AbortController; done: Promise<void> };
  private closing = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: RecoveryGate,
    private readonly media: MediaService,
    private readonly derivatives: DeviceMediaDerivativesService,
    private readonly settings: SettingsService
  ) {}

  async onModuleInit() {
    const job = await this.prisma.recoveryJob.findFirst();
    if (job && !job.error && ['transferring', 'verifying', 'importing', 'indexing', 'canceling'].includes(job.phase))
      this.launch(job);
  }

  async onModuleDestroy() {
    this.closing = true;
    this.work?.abort.abort();
    await this.work?.done;
  }

  async status(): Promise<RecoveryStatus> {
    const row = await this.prisma.recoveryJob.findFirst();
    const replacement = this.settings.getServerState().serverName;
    const volumes = await recoveryVolumes();
    if (!row) return { replacement, volumes, job: null };
    const { id, backupId, snapshot, revision, publicKey, serverUrl, verified } = row;
    const gallery = row.gallery as unknown as RecoveryGallery | null;
    const [derivatives] = gallery
      ? await this.prisma.$queryRaw<{ ready: number; pending: number; failed: number }[]>`
      SELECT count(*) FILTER (WHERE m."thumbnailPath" IS NOT NULL)::int AS ready,
             count(*) FILTER (WHERE m."derivativeDueAt" IS NOT NULL)::int AS pending,
             count(*) FILTER (WHERE m."derivativeDueAt" IS NULL AND m."thumbnailPath" IS NULL AND m."derivativeAttempts">0)::int AS failed
      FROM "Media" m JOIN "RecoveryPart" p ON p."mediaId"=m.id WHERE p."jobId"=${id}`
      : [null];
    return {
      replacement,
      volumes,
      job: {
        id,
        backupId,
        snapshot,
        revision,
        publicKey,
        serverUrl,
        verified,
        gallery,
        derivatives,
        replacement: row.replacement,
        bytes: Number(row.bytes),
        phase: row.phase as RecoveryPhase,
        review: row.review as unknown as RecoveryReview | null,
        failedPath: row.failedPath,
        imported: row.mapping
          ? await this.prisma.recoveryPart.count({ where: { jobId: id, publishedVersion: { not: null } } })
          : 0,
        point: row.point as unknown as RecoveryPoint | null,
        error: readApiMessage(row.error)?.message ?? null,
      },
    };
  }

  async prepare(dto: PrepareRecoveryRequest, owner: TokenPayload) {
    using _lock = reserve(this.busy, 'job', 'api.backupsAlreadyRunning');
    if (await this.prisma.recoveryJob.findFirst()) throw Err.Conflict('api.backup.recovering');
    if (!snapshotDate(dto.snapshot)) throw Err.BadRequest('api.backup.damaged');
    await this.gate.checkFresh(owner.sub);
    const id = randomUUID();
    await this.prisma.recoveryJob.create({
      data: {
        ...dto,
        id,
        serverUrl: serverUrl(dto.serverUrl),
        replacement: this.settings.getServerState().serverName,
        ...createBackupKeys(id),
      },
    });
    return this.status();
  }

  private async get(id: string) {
    const job = await this.prisma.recoveryJob.findUnique({ where: { id } });
    if (!job) throw Err.NotFound('api.backupsErrorNotFound');
    return job;
  }

  async start(id: string, peerKey: string, owner: TokenPayload) {
    using _lock = reserve(this.busy, 'job', 'api.backupsAlreadyRunning');
    const job = await this.get(id);
    if (this.work || job.phase !== 'approval' || job.replacement !== this.settings.getServerState().serverName)
      throw Err.Conflict('api.backup.recovering');
    // Authenticate before reserving the target. An incorrect peer key or
    // unreachable address must leave a draft that can be discarded locally.
    const point = await signedCall(recoveryPeer({ ...job, peerKey }), job.serverUrl)<RecoveryPoint>('preview', {});
    if (point.revision !== job.revision || point.backupId !== job.backupId || point.snapshot !== job.snapshot)
      throw invalidCopy();
    await checkCapacity(point);
    const claimed = await this.gate.claim(owner.sub, () =>
      this.prisma.recoveryJob.update({
        where: { id },
        data: { phase: 'transferring', peerKey, point: point as unknown as Prisma.InputJsonValue },
      })
    );
    this.launch(claimed);
    return this.status();
  }

  async importLibrary(id: string) {
    using _lock = reserve(this.busy, 'job', 'api.backupsAlreadyRunning');
    const job = await this.get(id);
    if (this.work || job.phase !== 'staged' || !job.review) throw Err.Conflict('api.backup.recovering');
    this.launch(await this.prisma.recoveryJob.update({ where: { id }, data: { phase: 'importing' } }));
    return this.status();
  }

  async retry(id: string) {
    using _lock = reserve(this.busy, 'job', 'api.backupsAlreadyRunning');
    const job = await this.get(id);
    if (!this.work && job.phase === 'imported' && !job.error) {
      await this.prisma.$executeRaw`UPDATE "Media" SET "derivativeDueAt"=NOW(), "derivativeAttempts"=0
        WHERE "derivativeDueAt" IS NULL AND "thumbnailPath" IS NULL AND "derivativeAttempts">0
        AND id IN (SELECT "mediaId" FROM "RecoveryPart" WHERE "jobId"=${id})`;
      this.derivatives.wake();
      return this.status();
    }
    if (this.work || !job.error) throw Err.Conflict('api.backupsAlreadyRunning');
    const phase = job.phase === 'verifying' ? 'transferring' : job.phase;
    this.launch(
      await this.prisma.recoveryJob.update({ where: { id }, data: { error: null, failedPath: null, phase } })
    );
    return this.status();
  }

  async cancel(id: string) {
    using _lock = reserve(this.busy, 'job', 'api.backupsAlreadyRunning');
    const job = await this.get(id);
    if (job.phase === 'canceling') return this.status();
    if (job.phase === 'approval') {
      await this.prisma.recoveryJob.delete({ where: { id } });
    } else {
      this.work?.abort.abort();
      await this.work?.done;
      this.launch(
        await this.prisma.recoveryJob.update({
          where: { id },
          data: { phase: 'canceling', error: null, failedPath: null },
        })
      );
    }
    return this.status();
  }

  private launch(job: RecoveryJob) {
    const abort = new AbortController();
    const done = this.execute(job, abort.signal)
      .catch(() => Logger.error('Could not persist recovery progress.'))
      .finally(() => {
        this.work = undefined;
      });
    this.work = { abort, done };
  }

  private async execute(job: RecoveryJob, signal: AbortSignal) {
    const where = { id: job.id };
    let failedPath: string | null = null;
    try {
      if (job.phase === 'canceling') {
        await undoGallery(this.prisma, job, this.derivatives);
        await undoImport(this.prisma, job);
        await removeStaging(this.prisma, job.id);
        const result = await signedCall(recoveryPeer(job), job.serverUrl, signal)<{ released: boolean }>('release', {});
        if (!result.released) throw invalidCopy();
        await this.prisma.recoveryJob.delete({ where });
        this.gate.release();
        return;
      }
      if (job.phase === 'importing' || job.phase === 'indexing') {
        const visiting = (path: string) => {
          failedPath = path;
        };
        if (job.phase === 'importing') {
          await importRecovery(this.prisma, job, signal, visiting);
          signal.throwIfAborted();
          job = await this.prisma.recoveryJob.update({ where, data: { phase: 'indexing' } });
        }
        const gallery = await indexRecovery(this.prisma, job, this.media, signal, visiting, () =>
          this.derivatives.wake()
        );
        signal.throwIfAborted();
        // Album restoration still owns publication.
        await this.prisma.recoveryJob.update({ where, data: { phase: 'imported', gallery: { ...gallery } } });
        return;
      }
      await transferRecovery(this.prisma, job, signal);
      signal.throwIfAborted();
      const { review } = await planRecovery(this.prisma, job.id);
      await this.prisma.recoveryJob.update({ where, data: { phase: 'staged', review: { ...review } } });
    } catch (error) {
      if (signal.aborted && this.closing) return;
      const reason = error instanceof HttpException ? readApiMessage(error.getResponse())?.message : undefined;
      const low = isRecord(error) && (error.code === 'ENOSPC' || error.code === 'EDQUOT');
      const message = low
        ? 'api.backup.lowSpace'
        : (reason ??
          (job.phase === 'canceling'
            ? 'api.backup.cleanupFailed'
            : job.phase === 'importing'
              ? 'api.backup.importFailed'
              : job.phase === 'indexing'
                ? 'api.backup.indexFailed'
                : 'api.backup.interrupted'));
      await this.prisma.recoveryJob.update({ where, data: { error: message, failedPath } });
    }
  }
}
