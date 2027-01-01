import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@repo/shared/server';
import { stat } from 'node:fs/promises';
import { FileScope } from '@/common/file-scope';
import { environment } from '@/common/env.validation';
import { asStoredMetadata } from '@/common/captured-at';
import {
  canProcessExtraJpeg,
  getStoredThumbnailPathForMedia,
  mediaFileVersion,
  probeVideo,
  verifiedMediaVersion,
} from '@/common/media-assets';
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
  files: {
    where: { role: 'main', available: true },
    select: { path: true, hash: true, size: true, fileVersion: true },
  },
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
    await this.drain();
  }

  async drain() {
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
    const extra = canProcessExtraJpeg() && [...this.active.values()].every(({ job }) => isJpeg(job));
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
    const { metadata, files, ...version } = job;
    const where = { ...version, deletedAt: null };
    const retry = RETRY_MS[job.derivativeAttempts];
    try {
      using scope = new FileScope(environment.storagePath);
      const source = scope.storedFile(job.shelfId, job.path).path;
      const main = files.find((file) => file.path === job.path && file.hash === job.hash);
      const before = main && (await verifiedMediaVersion(source, main));
      if (!before) throw new Error('Unavailable original');
      const video = isSupportedVideo(job.path)
        ? await probeVideo(source).catch((error) => {
            if (retry !== undefined) throw error;
            return { mediaType: 'video' as const };
          })
        : undefined;
      const thumbnailPath = getStoredThumbnailPathForMedia(job);
      return await this.assets.generate({
        mediaPath: source,
        mediaName: job.path,
        thumbnailPath,
        verify: async () => {
          if (before !== mediaFileVersion(await stat(source, { bigint: true }))) throw new Error('Changed original');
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
          const after = scope.storedFile(job.shelfId, job.path).path;
          if (before !== mediaFileVersion(await stat(after, { bigint: true }))) {
            throw new Error('Changed original');
          }
          const file = await tx.mediaFile.updateMany({
            where: { mediaId: job.id, path: job.path, hash: job.hash, available: true, role: 'main' },
            data: { displayable: true, fileVersion: before },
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
