import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@repo/shared/server';
import { lstat } from 'node:fs/promises';
import os from 'node:os';
import { asStoredMetadata } from '@/common/captured-at';
import { getStoredThumbnailPathForMedia, hashFile, probeVideo, resolveStoredMediaPath } from '@/common/media-assets';
import { getFileMimeType, isSupportedVideo } from '@repo/shared/common';
import { MediaDerivativesService } from './media-derivatives.service';
import { PrismaService } from '@/common/prisma.service';

const BASE_CONCURRENCY = 2;
const RETRY_MS = [2_000, 10_000];
const select = {
  id: true,
  shelfId: true,
  path: true,
  hash: true,
  capturedAt: true,
  updatedAt: true,
  metadata: true,
  derivativeDueAt: true,
  derivativeAttempts: true,
} satisfies Prisma.MediaSelect;
type Job = Prisma.MediaGetPayload<{ select: typeof select }>;
const isJpeg = (job: Job) => getFileMimeType(job.path) === 'image/jpeg';

@Injectable()
export class DeviceMediaDerivativesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly active = new Map<string, { job: Job; finished: Promise<void> }>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  private requested = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: MediaDerivativesService
  ) {}

  onApplicationBootstrap() {
    this.wake();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
    await Promise.all([...this.active.values()].map(({ finished }) => finished));
  }

  // Serialize selection, but refill each free slot without waiting for a slower sibling.
  wake() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.requested = true;
    this.running ??= this.fillSlots()
      .catch(() => this.schedule(10_000))
      .finally(() => {
        this.running = undefined;
        if (this.requested) this.wake();
      });
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.wake(), ms).unref();
  }

  private async fillSlots() {
    this.requested = false;
    // Only allow the measured third JPEG slot with CPU and memory headroom.
    // Keep videos and heavier codecs at their original limit.
    const extra =
      os.availableParallelism() >= 4 &&
      process.availableMemory() >= 1024 ** 3 &&
      [...this.active.values()].every(({ job }) => isJpeg(job));
    const slots = BASE_CONCURRENCY + Number(extra) - this.active.size;
    if (slots <= 0) return;
    const jobs = await this.prisma.media.findMany({
      where: { deletedAt: null, derivativeDueAt: { not: null }, id: { notIn: [...this.active.keys()] } },
      orderBy: { derivativeDueAt: 'asc' },
      select,
      take: slots,
    });
    if (this.stopped) return;
    // Keep the queue in due order when the next job would exceed the codec limit.
    const jpegBatch = jobs.every(isJpeg);
    for (const job of jobs) {
      const delay = job.derivativeDueAt!.getTime() - Date.now();
      if (delay > 0) return this.schedule(delay);
      if (this.active.size >= BASE_CONCURRENCY && !jpegBatch) return;
      const finished = this.process(job).then(
        () => {
          this.active.delete(job.id);
          this.wake();
        },
        () => {
          this.active.delete(job.id);
          this.schedule(10_000);
        }
      );
      this.active.set(job.id, { job, finished });
    }
  }

  private async process(job: Job) {
    const { metadata, ...version } = job;
    const where = { ...version, deletedAt: null };
    const retry = RETRY_MS[job.derivativeAttempts];
    try {
      const source = resolveStoredMediaPath(job.shelfId, job.path);
      const before = await lstat(source);
      if (!before.isFile()) throw new Error('Unavailable original');
      const video = isSupportedVideo(source)
        ? await probeVideo(source).catch((error) => {
            if (retry !== undefined) throw error;
            return { mediaType: 'video' as const };
          })
        : undefined;
      const thumbnailPath = getStoredThumbnailPathForMedia(job);
      return await this.assets.generate({
        mediaPath: source,
        thumbnailPath,
        verify: async () => {
          if ((await hashFile(source)) !== job.hash) throw new Error('Changed original');
        },
        // Hold the exact version only during publication, preserving the collision token.
        claim: async (tx) => {
          const updated = await tx.media.updateMany({
            where,
            data: {
              updatedAt: job.updatedAt,
              derivativeDueAt: null,
              thumbnailPath,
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
          return true;
        },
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
    }
  }
}
