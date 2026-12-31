import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { API_PREFIX_PATH, getFileMimeType, isSupportedImage, mediaDerivativePath } from '@repo/shared/common';
import type { Media, MediaSettings, Prisma } from '@repo/shared/server';
import { hash } from 'node:crypto';
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { locks } from 'node:worker_threads';
import sharp from 'sharp';
import { rgbaToThumbHash } from 'thumbhash';
import {
  prepareMediaDerivatives,
  previewForThumbnail,
  resolveStoredDerivativePath,
  resolveStoredThumbnailPath,
} from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { environment } from '@/common/env.validation';
import { FileScope } from '@/common/file-scope';
import { readFileStream } from '@/common/stream-file';

import { SettingsService } from './settings.service';

export const MEDIA_SETTINGS_LOCK = 'gallery-media-settings';

// Work from the small, oriented JPEG, including video frames. Never decode an original on a Gallery read.
async function thumbnailMetadata(path: string) {
  const jpeg = await readFile(path);
  const { data, info } = await sharp(jpeg)
    .resize(32, 32, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    thumbnailVersion: hash('sha256', jpeg, 'base64url'),
    thumbHash: Buffer.from(rgbaToThumbHash(info.width, info.height, data)).toString('base64'),
  };
}

type GenerateOptions = {
  mediaPath: string;
  mediaName?: string;
  thumbnailPath: string;
  only?: 'thumbnails' | 'previews';
  verify?: () => Promise<void>;
  claim?: (tx: Prisma.TransactionClient) => Promise<boolean>;
};

@Injectable()
export class MediaDerivativesService {
  private readonly logger = new Logger(MediaDerivativesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly server: SettingsService
  ) {}

  get settings(): MediaSettings {
    return this.server.getSettings();
  }

  async storage() {
    // Derivatives are shared by content, so count stored paths only once, including for trashed media.
    const [row] = await this.prisma.$queryRaw<
      {
        thumbnails: number;
        thumbnailBytes: number;
        previews: number;
        previewBytes: number;
      }[]
    >`
      SELECT count(*) FILTER (WHERE path LIKE 'thumbnails/%')::int AS thumbnails,
        coalesce(sum(size) FILTER (WHERE path LIKE 'thumbnails/%'), 0)::float8 AS "thumbnailBytes",
        count(*) FILTER (WHERE path LIKE 'previews/%')::int AS previews,
        coalesce(sum(size) FILTER (WHERE path LIKE 'previews/%'), 0)::float8 AS "previewBytes"
      FROM "MediaDerivative"`;
    return {
      thumbnails: { count: row.thumbnails, bytes: row.thumbnailBytes },
      previews: { count: row.previews, bytes: row.previewBytes },
    };
  }

  thumbnailUrl(id: string) {
    return API_PREFIX_PATH + mediaDerivativePath(id, 'thumbnail', this.server.thumbnailRevision || undefined);
  }

  get activePreviewRevision() {
    return this.settings.previewsEnabled ? this.server.previewRevision : undefined;
  }

  refreshCache(thumbnails: boolean) {
    return this.server.refreshCache(thumbnails);
  }

  // A settings change waits for in-flight writers, so clearing previews cannot race a late publication.
  generate(options: GenerateOptions) {
    return locks.request('write:' + options.thumbnailPath, () =>
      locks.request(MEDIA_SETTINGS_LOCK, { mode: 'shared' }, () => this.prepare(options))
    );
  }

  private async prepare({ mediaPath, mediaName = mediaPath, thumbnailPath, only, verify, claim }: GenerateOptions) {
    const previewPath = previewForThumbnail(thumbnailPath);
    const thumbnail = only !== 'previews' ? resolveStoredThumbnailPath(thumbnailPath) : undefined;
    const preview =
      only !== 'thumbnails' && this.settings.previewsEnabled && isSupportedImage(mediaName)
        ? resolveStoredDerivativePath(previewPath, 'previews')
        : undefined;
    if (!thumbnail && !preview) return false;

    const suffix = '.pending.jpg';
    const temporary = new Set([thumbnail, preview].filter((file) => !!file).map((file) => file + suffix));
    try {
      const mimeType = await prepareMediaDerivatives({
        mediaPath,
        mediaName,
        settings: this.settings,
        thumbnailPath: thumbnail && thumbnail + suffix,
        previewPath: preview && preview + suffix,
      });
      const metadata = thumbnail ? await thumbnailMetadata(thumbnail + suffix) : undefined;
      await verify?.();

      // The old file remains readable until a complete sibling replaces it with one atomic rename.
      return await locks.request(previewPath, () =>
        this.prisma.$transaction(async (tx) => {
          if (claim && !(await claim(tx))) return false;
          const publish = async (path: string, target: string, mimeType: string) => {
            const { size } = await stat(target + suffix);
            const fields = { size, mimeType, ...(target === thumbnail && metadata) };
            await tx.mediaDerivative.upsert({
              where: { path },
              create: { path, ...fields },
              update: fields,
            });
            await rename(target + suffix, target);
            temporary.delete(target + suffix);
          };
          if (thumbnail) await publish(thumbnailPath, thumbnail, 'image/jpeg');
          if (preview && mimeType) await publish(previewPath, preview, mimeType);
          return true;
        })
      );
    } finally {
      await Promise.allSettled([...temporary].map((file) => rm(file, { force: true })));
    }
  }

  async stream(directory: 'previews' | 'thumbnails', path: string, type: string) {
    using scope = new FileScope(environment.appDataPath);
    const entry = scope.storedFile(directory, path);
    const file = await open(entry.path);
    return new StreamableFile(readFileStream(file, entry.stats.size), { type, length: entry.stats.size });
  }

  async preview(mediaPath: string, mediaName: string, thumbnailPath: string) {
    if (!this.settings.previewsEnabled || !isSupportedImage(mediaName)) return null;
    const path = previewForThumbnail(thumbnailPath);
    // Pin the file handle and its matching MIME type before a replacement can change either.
    const read = () =>
      locks.request(path, { mode: 'shared' }, async () => {
        if (!this.settings.previewsEnabled) return null;
        const record = await this.prisma.mediaDerivative.findUnique({ where: { path } });
        // A preview is either the unchanged image or a resized JPEG. Regenerate stale MIME records.
        if (!record || (record.mimeType !== 'image/jpeg' && record.mimeType !== getFileMimeType(mediaName)))
          return null;
        try {
          return await this.stream('previews', path, record.mimeType);
        } catch (error) {
          if (!(error instanceof NotFoundException) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          return null;
        }
      });
    const cached = await read();
    if (cached) return cached;
    // Backfill on first use after previews are re-enabled.
    return locks.request('generate:' + path, async () => {
      const existing = await read();
      if (existing) return existing;
      await this.generate({ mediaPath, mediaName, thumbnailPath, only: 'previews' });
      return read();
    });
  }

  // Permanent removal must also discard full-resolution copies kept as previews.
  async removeUnused({ shelfId, hash, thumbnailPath }: Pick<Media, 'shelfId' | 'hash' | 'thumbnailPath'>) {
    if (!thumbnailPath?.startsWith('thumbnails/' + shelfId + '/')) return;
    const previewPath = previewForThumbnail(thumbnailPath);
    try {
      await locks.request('write:' + thumbnailPath, () =>
        locks.request(previewPath, async () => {
          const shared = await this.prisma.mediaFile.findFirst({
            where: { hash, media: { shelfId } },
            select: { id: true },
          });
          if (shared) return;
          await rm(resolveStoredThumbnailPath(thumbnailPath), { force: true });
          await rm(resolveStoredDerivativePath(previewPath, 'previews'), { force: true });
          await this.prisma.mediaDerivative.deleteMany({ where: { path: { in: [thumbnailPath, previewPath] } } });
        })
      );
    } catch (error) {
      this.logger.warn('Could not remove unused Gallery derivatives', error);
    }
  }

  clearPreview(path: string) {
    return locks.request(path, async () => {
      await rm(resolveStoredDerivativePath(path, 'previews'), { force: true });
      await this.prisma.mediaDerivative.deleteMany({ where: { path } });
    });
  }
}
