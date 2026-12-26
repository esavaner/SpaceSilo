import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { SUPPORTED_IMAGE_EXTENSIONS } from '@repo/shared/common';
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
import { environment } from '@/common/env.validation';
import { FileScope } from '@/common/file-scope';
import {
  getStoredThumbnailPathForMedia,
  matchesThumbnail,
  mediaFileVersion,
  resolveStoredMediaPath,
  verifiedMediaVersion,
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

  async hasPreviews() {
    return !!(await this.prisma.mediaDerivative.findFirst({ where: previews, select: { path: true } }));
  }

  async storage(): Promise<MediaStorageStats> {
    const [originals, derivatives] = await Promise.all([
      this.prisma.mediaFile.aggregate({ _count: true, _sum: { size: true }, where: { available: true } }),
      this.assets.storage(),
    ]);
    return { originals: { count: originals._count, bytes: Number(originals._sum.size ?? 0) }, ...derivatives };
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
          shelfId: true,
          thumbnailPath: true,
          updatedAt: true,
          files: {
            where: { available: true, role: 'main' },
            select: { path: true, hash: true, fileVersion: true, size: true },
          },
        },
      });
      for (const { files, ...item } of page) {
        yield async () => {
          const main = files.find((file) => file.path === item.path && file.hash === item.hash);
          using scope = new FileScope(environment.storagePath);
          const entry = scope.storedFile(item.shelfId, item.path);
          const version = main && (await verifiedMediaVersion(entry.path, main));
          if (!version) throw new Error('Unavailable or changed original');
          const thumbnailPath = item.thumbnailPath ?? getStoredThumbnailPathForMedia(item);
          if (!matchesThumbnail(item.shelfId, item.hash, thumbnailPath)) throw new Error('Invalid thumbnail path');
          const published = await this.assets.generate({
            mediaPath: entry.path,
            mediaName: item.path,
            thumbnailPath,
            only,
            claim: async (tx) => {
              const after = await lstat(resolveStoredMediaPath(item.shelfId, item.path), { bigint: true });
              if (mediaFileVersion(after) !== version) return false;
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
