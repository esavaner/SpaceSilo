import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@repo/shared/server';
import { lstat, rename, rm } from 'node:fs/promises';
import { asStoredMetadata } from '@/common/captured-at';
import {
  getPreviewOutputPath,
  getStoredThumbnailPathForMedia,
  getThumbnailOutputPath,
  hashFile,
  isSupportedVideo,
  prepareMediaDerivatives,
  probeVideo,
  resolveStoredMediaPath,
} from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';

const CONCURRENCY = 2;
const RETRY_MS = [2_000, 10_000];
const select = {
  id: true,
  groupId: true,
  path: true,
  hash: true,
  capturedAt: true,
  updatedAt: true,
  metadata: true,
  derivativeDueAt: true,
  derivativeAttempts: true,
} satisfies Prisma.MediaSelect;
type Job = Prisma.MediaGetPayload<{ select: typeof select }>;

@Injectable()
export class DeviceMediaDerivativesService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  private requested = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    this.wake();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  // The single core process keeps only the current batch in memory. PostgreSQL owns the backlog.
  wake() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.requested = true;
    this.running ??= this.drain()
      .catch(() => this.schedule(10_000))
      .finally(() => {
        this.running = undefined;
        if (this.requested) this.wake();
      });
  }

  private schedule(ms: number) {
    if (!this.stopped) this.timer = setTimeout(() => this.wake(), ms).unref();
  }

  private async drain() {
    while (!this.stopped) {
      this.requested = false;
      const jobs = await this.prisma.media.findMany({
        where: { deletedAt: null, derivativeDueAt: { not: null } },
        orderBy: { derivativeDueAt: 'asc' },
        select,
        take: CONCURRENCY,
      });
      const now = Date.now();
      const due = jobs.filter((job) => job.derivativeDueAt!.getTime() <= now);
      if (!due.length) {
        if (jobs.length) this.schedule(jobs[0].derivativeDueAt!.getTime() - now);
        return;
      }
      const results = await Promise.allSettled(due.map((job) => this.process(job)));
      if (results.some((result) => result.status === 'rejected')) {
        this.schedule(10_000);
        return;
      }
    }
  }

  private async process(job: Job) {
    const { metadata, ...version } = job;
    const where = { ...version, deletedAt: null };
    const retry = RETRY_MS[job.derivativeAttempts];
    const temporary: string[] = [];
    try {
      const source = resolveStoredMediaPath(job.groupId, job.path);
      const before = await lstat(source);
      if (!before.isFile()) throw new Error('Unavailable original');
      const thumbnail = getThumbnailOutputPath(job);
      const preview = getPreviewOutputPath(job);
      // A retry must never reuse partial output from a previous process.
      const thumbnailPath = `${thumbnail}.${job.id}.pending.jpg`;
      const previewPath = `${preview}.${job.id}.pending.jpg`;
      temporary.push(thumbnailPath, previewPath);
      await Promise.all(temporary.map((file) => rm(file, { force: true })));
      const video = isSupportedVideo(source)
        ? await probeVideo(source).catch((error) => {
            if (retry !== undefined) throw error;
            return { mediaType: 'video' as const };
          })
        : undefined;
      const output = await prepareMediaDerivatives({ mediaPath: source, thumbnailPath, previewPath });
      if ((await hashFile(source)) !== job.hash) throw new Error('Changed original');

      // Claim this exact version and hold the row only during publication. Derivatives
      // must not change the collision token or capture date.
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.media.updateMany({
          where,
          data: {
            updatedAt: job.updatedAt,
            derivativeDueAt: null,
            thumbnailPath: getStoredThumbnailPathForMedia(job),
            metadata: video ? { ...asStoredMetadata(metadata), ...video } : undefined,
          },
        });
        if (!updated.count) return false;
        const after = await lstat(source);
        if (before.ino !== after.ino || before.ctimeMs !== after.ctimeMs || before.size !== after.size) {
          throw new Error('Changed original');
        }
        const file = await tx.mediaFile.updateMany({
          where: { mediaId: job.id, path: job.path, hash: job.hash, available: true, role: 'main' },
          data: { displayable: true },
        });
        if (file.count !== 1) throw new Error('Unavailable main file');
        if (output.previewPath) await rename(output.previewPath, preview);
        await rename(output.thumbnailPath, thumbnail);
        return true;
      });
    } catch {
      await this.prisma.media.updateMany({
        where,
        data: {
          updatedAt: job.updatedAt,
          derivativeAttempts: { increment: 1 },
          derivativeDueAt: retry === undefined ? null : new Date(Date.now() + retry),
        },
      });
      return false;
    } finally {
      await Promise.allSettled(temporary.map((file) => rm(file, { force: true })));
    }
  }
}
