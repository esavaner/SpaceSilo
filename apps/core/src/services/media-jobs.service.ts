import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type {
  MediaJob,
  MediaSettings,
  MediaJobResponse,
  MediaStorageStats,
  Prisma,
  StartMediaJobRequest,
} from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { locks } from 'node:worker_threads';
import { Err } from '@/common/api-message';
import {
  getStoredThumbnailPathForMedia,
  resolveStoredMediaPath,
  SUPPORTED_IMAGE_EXTENSIONS,
} from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { MEDIA_SETTINGS_LOCK, MediaDerivativesService } from './media-derivatives.service';

const PAGE_SIZE = 100;
const previews = { path: { startsWith: 'previews/' } };

@Injectable()
export class MediaJobsService implements OnModuleDestroy {
  private readonly logger = new Logger(MediaJobsService.name);
  private running?: Promise<void>;
  private stopped = false;
  private job: MediaJob | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: MediaDerivativesService
  ) {}

  async onModuleDestroy() {
    this.stopped = true;
    await this.running;
  }

  getState(): MediaJobResponse {
    return { job: this.job };
  }

  async storage(): Promise<MediaStorageStats> {
    const aggregate = { _count: true, _sum: { size: true } } as const;
    const [originals, thumbnails, previewFiles] = await Promise.all([
      this.prisma.mediaFile.aggregate({ ...aggregate, where: { available: true } }),
      this.prisma.mediaDerivative.aggregate({ ...aggregate, where: { path: { startsWith: 'thumbnails/' } } }),
      this.prisma.mediaDerivative.aggregate({ ...aggregate, where: previews }),
    ]);
    const stats = (row: typeof originals) => ({ count: row._count, bytes: Number(row._sum.size ?? 0) });
    return { originals: stats(originals), thumbnails: stats(thumbnails), previews: stats(previewFiles) };
  }

  withSettingsLock<T>(operation: () => T | Promise<T>, next?: MediaSettings) {
    const check = () => {
      if (this.job?.status !== 'running') return;
      const current = this.assets.settings;
      // The owner can still restore access or adjust upload limits during a long job.
      if (
        !next ||
        next.previewsEnabled !== current.previewsEnabled ||
        next.thumbnailMaxSize !== current.thumbnailMaxSize ||
        next.previewMaxSize !== current.previewMaxSize
      ) {
        throw Err.Conflict('api.settingsMediaBusy');
      }
    };
    check();
    return locks.request(MEDIA_SETTINGS_LOCK, async () => {
      check();
      return operation();
    });
  }

  start({ action }: StartMediaJobRequest) {
    return this.withSettingsLock(() => {
      const enabled = this.assets.settings.previewsEnabled;
      if ((action === 'clearPreviews' && enabled) || (action === 'previews' && !enabled)) {
        throw Err.Conflict('api.settingsPreviewMode');
      }
      this.job = { id: randomUUID(), action, status: 'running', total: 0, processed: 0, failed: 0 };
      this.running = this.run(this.job);
      return this.getState();
    });
  }

  private async run(job: MediaJob) {
    try {
      const tasks = job.action === 'clearPreviews' ? this.clearTasks(job) : this.regenerateTasks(job, job.action);
      for await (const task of tasks) {
        if (this.stopped) return;
        try {
          await task();
        } catch (error) {
          this.logger.warn(`Gallery ${job.action} failed for one item`, error);
          job.failed++;
        }
        job.processed++;
        job.total = Math.max(job.processed, job.total);
      }
      // A concurrent purge can reduce the initial count.
      job.total = job.processed;
      if (job.processed > job.failed) await this.assets.refreshCache(job.action === 'thumbnails');
      job.status = 'completed';
    } catch (error) {
      this.logger.error('Gallery maintenance failed', error);
      job.status = 'failed';
    }
  }

  private async *clearTasks(job: MediaJob) {
    job.total = await this.prisma.mediaDerivative.count({ where: previews });
    let cursor: string | undefined;
    while (true) {
      const page = await this.prisma.mediaDerivative.findMany({
        where: { path: { ...previews.path, gt: cursor } },
        orderBy: { path: 'asc' },
        take: PAGE_SIZE,
        select: { path: true },
      });
      for (const { path } of page) yield () => this.assets.clearPreview(path);
      if (page.length < PAGE_SIZE) return;
      cursor = page[page.length - 1].path;
    }
  }

  private async *regenerateTasks(job: MediaJob, only: 'thumbnails' | 'previews') {
    const where: Prisma.MediaWhereInput = {
      createdAt: { lte: new Date() },
      derivativeDueAt: null,
      files: { some: { available: true, displayable: true, role: 'main' } },
      ...(only === 'previews' && {
        OR: [...SUPPORTED_IMAGE_EXTENSIONS].map((endsWith) => ({ path: { endsWith, mode: 'insensitive' as const } })),
      }),
    };
    job.total = await this.prisma.media.count({ where });
    let cursor: string | undefined;
    while (true) {
      const page = await this.prisma.media.findMany({
        where: { ...where, id: { gt: cursor } },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        select: {
          id: true,
          path: true,
          hash: true,
          capturedAt: true,
          groupId: true,
          thumbnailPath: true,
          updatedAt: true,
        },
      });
      for (const item of page) {
        yield async () => {
          const mediaPath = resolveStoredMediaPath(item.groupId, item.path);
          const thumbnailPath = item.thumbnailPath ?? getStoredThumbnailPathForMedia(item);
          const before = await lstat(mediaPath);
          if (!before.isFile()) throw new Error('Unavailable original');
          const published = await this.assets.generate({
            mediaPath,
            thumbnailPath,
            only,
            claim: async (tx) => {
              const after = await lstat(mediaPath);
              if (before.ino !== after.ino || before.ctimeMs !== after.ctimeMs || before.size !== after.size)
                return false;
              if (item.thumbnailPath || only === 'previews') {
                return !!(await tx.media.findUnique({ where: item, select: { id: true } }));
              }
              const result = await tx.media.updateMany({
                where: item,
                data: { thumbnailPath, updatedAt: item.updatedAt },
              });
              return result.count === 1;
            },
          });
          if (!published) throw new Error('Original changed during regeneration');
        };
      }
      if (page.length < PAGE_SIZE) return;
      cursor = page[page.length - 1].id;
    }
  }
}
