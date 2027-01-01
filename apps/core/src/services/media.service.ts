import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { isUniqueConflict, PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import {
  API_PREFIX_PATH,
  galleryRowKey,
  getFileExtension,
  getFileMimeType,
  mediaDerivativePath,
  mediaFilePath,
  numberedFilename,
  storedComponentRole,
  isCaptureOffset,
  isGalleryDate,
  type TrashAction,
  requiredTrashAccess,
  isRawImage,
  isRawPair,
  isSupportedImage,
  isSupportedMedia,
  isSupportedVideo,
} from '@repo/shared/common';
import {
  Prisma,
  type ChangeCaptureDateRequest,
  type UploadMediaRequest,
  type FindGalleryImagesRequest,
  type GalleryImageResponse,
  type ShelfAccessLevel,
  type Media,
  type MediaFile,
  type MediaFileInfoResponse,
  type MediaInfoResponse,
  type TokenPayload,
} from '@repo/shared/server';
import { locks } from 'node:worker_threads';
import * as fs from 'fs';
import * as path from 'path';
import { Err } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { FileScope } from '@/common/file-scope';
import { getStoredVideoDetails, type VideoAssetMetadata } from '@/common/video-assets';
import { asStoredMetadata, extractCapturedAt } from '@/common/captured-at';
import {
  canProcessExtraJpeg,
  getStoredMediaPath,
  getStemKeyForStoredPath,
  getStemKey,
  getStoredThumbnailPathForMedia,
  getUploadDirectory,
  hashFile,
  matchesThumbnail,
  mediaContentVersion,
  mediaFileVersion,
  parseExif,
  probeVideo,
  readImageDimensions,
  requiresImageDerivative,
  resolveStoredMediaPath,
  resolveStoredThumbnailPath,
  verifiedMediaVersion,
} from '@/common/media-assets';
import type { Response } from 'express';
import { formatErrorCode } from '@/common/utils';
import { createStreamableFile } from '@/common/stream-file';
import { ShelfAccessService } from './shelf-access.service';
import { resolveStorageShelfPath } from '@/common/shelf-path';
import { JwtService } from '@nestjs/jwt';
import { assertViewerVersion, signViewerToken, type ViewerUser } from '@/common/viewer-token';
import { DeviceMediaService } from './device-media.service';
import { GalleryPurgeService } from './gallery-purge.service';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';

const MEDIA_ASSET_SELECT = {
  id: true,
  capturedAt: true,
  thumbnailPath: true,
  derivativeDueAt: true,
} satisfies Prisma.MediaSelect;

const MEDIA_SCAN_SELECT = { ...MEDIA_ASSET_SELECT, path: true, hash: true } satisfies Prisma.MediaSelect;

const MEDIA_SUMMARY_SELECT = {
  ...MEDIA_ASSET_SELECT,
  path: true,
  updatedAt: true,
  files: { select: { role: true, hash: true, available: true } },
  createdAt: true,
  metadata: true,
  shelf: { select: { id: true, name: true } },
} satisfies Prisma.MediaSelect;

export type UploadedImageFile = Pick<Express.Multer.File, 'path' | 'originalname' | 'size'>;

type MediaSummary = Prisma.MediaGetPayload<{ select: typeof MEDIA_SUMMARY_SELECT }>;

export type MediaFileInput = {
  ownerId: string;
  shelfId: string;
  filePath: string;
  originalName: string;
  stemKey: string;
  size: number;
  modifiedAt: Date;
};

type AttachFileInput = MediaFileInput & {
  hash: string;
  fileVersion?: string;
  capturedAt?: Date | null;
};

type ManifestFileInput = Pick<AttachFileInput, 'filePath' | 'originalName' | 'hash' | 'size'> & {
  role: string;
  modifiedAt?: Date | null;
};

type IndexScannedFileInput = Omit<AttachFileInput, 'capturedAt'> & {
  existingFileId?: string;
  mediaId?: string;
};

type AssetMetadata = { mediaType: 'image' } | VideoAssetMetadata;

const withAssetMetadata = (metadata: unknown, assetMetadata?: AssetMetadata): Prisma.InputJsonObject | undefined => {
  const stored = asStoredMetadata(metadata);
  if (!assetMetadata) return Object.keys(stored).length ? stored : undefined;
  const { duration: _duration, width: _width, height: _height, ...rest } = stored;
  return { ...rest, ...assetMetadata };
};

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly albumService: AlbumService,
    private readonly jwtService: JwtService,
    private readonly shelfAccess: ShelfAccessService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly purges: GalleryPurgeService,
    private readonly assets: MediaDerivativesService,
    private readonly derivatives: DeviceMediaDerivativesService
  ) {}

  async changeCaptureDate(dto: ChangeCaptureDateRequest, user: TokenPayload) {
    const { capturedAt, offsetMinutes } = dto;
    const date = capturedAt === undefined ? undefined : new Date(capturedAt);
    if (
      (date !== undefined) === (offsetMinutes !== undefined) ||
      (date && !isGalleryDate(date)) ||
      (offsetMinutes !== undefined && !isCaptureOffset(offsetMinutes))
    ) {
      throw Err.BadRequest('api.photosCaptureDate');
    }
    const ids = await this.shelfAccess.editablePhotoIds(user, dto.photoIds);
    if (!ids.length) throw Err.BadRequest('api.photosPhotosMissing');

    const shift = Prisma.sql`${offsetMinutes} * interval '1 minute'`;
    const next = date ? Prisma.sql`${date.toISOString()}::timestamp` : Prisma.sql`"capturedAt" + ${shift}`;
    // Check the interval before adding it so even extreme shifts cannot overflow a timestamp.
    const withinRange = date
      ? Prisma.empty
      : Prisma.sql`
      AND ${shift} >= timestamp '0001-01-01' - "capturedAt"
      AND ${shift} < timestamp '10000-01-01' - "capturedAt"
    `;
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE "Media"
        SET "capturedAt" = ${next}, "updatedAt" = NOW(),
            "metadata" = COALESCE("metadata", '{}'::jsonb) || '{"captureDateEdited":true}'::jsonb
        WHERE "id" IN (${Prisma.join(ids)}) AND "deletedAt" IS NULL ${withinRange}
      `;
      if (count !== ids.length) throw Err.BadRequest('api.photosCaptureDate');
      await this.albumService.refreshCapturedAtForMedia(ids, tx);
      return { count };
    });
  }

  // Both Gallery and Trash hydrate only the IDs authorized for this page.
  async galleryTiles(
    db: Prisma.TransactionClient,
    rows: { id: string; type: string; direct?: boolean }[],
    query?: FindGalleryImagesRequest
  ) {
    const ids = (type: 'photo' | 'album') => rows.filter((row) => row.type === type).map((row) => row.id);
    const photoIds = ids('photo');
    const includeMainSizes = !!query?.includeMainSizes;
    const photos = photoIds.length
      ? await db.media.findMany({
          where: { id: { in: photoIds } },
          select: {
            ...MEDIA_SUMMARY_SELECT,
            deletedAt: true,
            files: { select: { ...MEDIA_SUMMARY_SELECT.files.select, path: includeMainSizes, size: includeMainSizes } },
          },
        })
      : [];
    const tiles = [
      ...photos.map((photo) => {
        const item = this.toGalleryImageResponse(photo);
        if (includeMainSizes) {
          const main = photo.files.find((file) => file.path === photo.path && file.role === 'main' && file.available);
          if (main) item.mainSize = Number(main.size);
        }
        return { item, path: photo.derivativeDueAt ? null : photo.thumbnailPath };
      }),
      ...(await this.albumService.galleryAlbumTiles(db, ids('album'))),
    ];
    const byId = new Map(tiles.map((tile) => [galleryRowKey(tile.item.type, tile.item.id), tile]));
    const paths = query ? tiles.flatMap(({ path }) => (path ? [path] : [])) : [];
    const thumbnails = paths.length
      ? await db.mediaDerivative.findMany({
          where: { path: { in: paths } },
          select: { path: true, thumbnailVersion: true, thumbHash: true },
        })
      : [];
    const byPath = new Map(thumbnails.map((thumbnail) => [thumbnail.path, thumbnail]));
    // Follow the SQL order exactly, including ties at a cursor or a bulk deletion.
    return rows.map(({ type, id, direct }) => {
      const { item, path } = byId.get(galleryRowKey(type, id))!;
      if (direct) item.parentAlbumId = query?.parentAlbumId;
      const thumbnail = path && byPath.get(path);
      if (thumbnail) {
        item.thumbnailVersion = thumbnail.thumbnailVersion ?? undefined;
        item.thumbHash = thumbnail.thumbHash ?? undefined;
      }
      return item;
    });
  }

  private toGalleryImageResponse(media: MediaSummary & { deletedAt?: Date | null }): GalleryImageResponse {
    const imagePath = API_PREFIX_PATH + mediaFilePath(media.id);
    const revision = this.assets.activePreviewRevision;
    return {
      id: media.id,
      type: 'photo',
      name: path.posix.basename(media.path),
      version: media.updatedAt.toISOString(),
      contentVersion: mediaContentVersion(media.files),
      incomplete: media.files.some((file) => !file.available),
      imagePath,
      previewPath:
        revision === undefined ? imagePath : API_PREFIX_PATH + mediaDerivativePath(media.id, 'preview', revision),
      thumbnailPath: media.thumbnailPath ? this.assets.thumbnailUrl(media.id) : undefined,
      thumbnailPending: Boolean(media.derivativeDueAt && !media.deletedAt),
      shelfId: media.shelf.id,
      shelfName: media.shelf.name,
      displayable: Boolean(media.thumbnailPath) || asStoredMetadata(media.metadata).mediaType === 'video',
      ...getStoredVideoDetails(media.metadata),
      sidecarCount: Math.max(media.files.length - 1, 0),
      capturedAt: media.capturedAt,
      createdAt: media.createdAt,
    };
  }

  private async requirePhoto<T extends { shelfId: string }>(photo: T | null, user: TokenPayload) {
    if (!photo) throw Err.NotFound('api.photosErrorNotFound');
    const access = await this.shelfAccess.assert(user, photo.shelfId);
    return { ...photo, access };
  }

  async trash(photoIds: string[], user: TokenPayload) {
    const ids = await this.shelfAccess.editablePhotoIds(user, photoIds);
    const where = { deletedAt: null, shelf: this.shelfAccess.accessibleShelfFilter(user, 'edit') };
    return { count: await this.setDeletedAt(ids, where, new Date()) };
  }

  async changeTrash(scope: Prisma.MediaWhereInput, action: TrashAction, user: TokenPayload) {
    const shelf = this.shelfAccess.accessibleShelfFilter(user, requiredTrashAccess('photo', action));
    const where = { ...scope, shelf };
    let count = 0;
    for (;;) {
      const photos = await this.prisma.media.findMany({
        where,
        select: { id: true, shelfId: true, deletedAt: true },
        take: 200,
      });
      if (!photos.length) return { count };
      if (action === 'restore') {
        count += await this.setDeletedAt(
          photos.map(({ id }) => id),
          where,
          null
        );
      } else {
        for (const photo of photos) {
          if (!(await this.purges.purge(photo, { user }))) throw Err.Conflict('api.photo.purgeChanged');
          count++;
        }
      }
    }
  }

  private async setDeletedAt(ids: string[], where: Prisma.MediaWhereInput, deletedAt: Date | null) {
    const count = await this.prisma.$transaction(async (tx) => {
      await this.deviceMedia.lockReceiptOwners(ids, tx);
      // Recheck the request cutoff and access after waiting for concurrent writes.
      const updated = await tx.media.updateManyAndReturn({
        where: { ...where, id: { in: ids } },
        data: { deletedAt },
        select: { id: true },
      });
      const changed = updated.map((photo) => photo.id);
      if (deletedAt) await this.deviceMedia.markTrashed(changed, tx);
      else await this.deviceMedia.markRestored(changed, tx);
      await this.albumService.refreshCapturedAtForMedia(changed, tx);
      return changed.length;
    });
    if (!deletedAt && count) this.derivatives.wake();
    return count;
  }

  private async resolveUploadTarget(shelfId: string, originalName: string, capturedAt: Date | null) {
    const stem = getStemKey('', originalName);

    if (!capturedAt) {
      // Only a unique filename stem can resolve an undated companion across months.
      const matchingMedia = await this.prisma.$queryRaw<Pick<Media, 'path' | 'stemKey' | 'capturedAt'>[]>`
        SELECT path, "stemKey", "capturedAt" FROM "Media"
        WHERE "shelfId" = ${shelfId} AND "deletedAt" IS NULL
          AND split_part("stemKey", '/', -1) = ${stem}
          AND starts_with(path, ${shelfId + '/_media/'})
        LIMIT 2`;

      if (matchingMedia.length === 1) {
        const match = matchingMedia[0];
        return {
          directory: path.dirname(resolveStoredMediaPath(shelfId, match.path)),
          stemKey: match.stemKey,
          capturedAt: match.capturedAt,
        };
      }
    }

    const resolvedCapturedAt = capturedAt ?? new Date();
    const directory = getUploadDirectory(shelfId, resolvedCapturedAt);
    return {
      directory,
      stemKey: getStemKey(path.relative(resolveStorageShelfPath(shelfId), directory), originalName),
      capturedAt: resolvedCapturedAt,
    };
  }

  // Trashed items still reserve their names. Organizing can keep the item's own stem.
  async stemOccupied(shelfId: string, stemKey: string, exceptId?: string) {
    const owner = await this.prisma.media.findUnique({
      where: { shelfId_stemKey: { shelfId, stemKey } },
      select: { id: true },
    });
    return !!owner && owner.id !== exceptId;
  }

  async create(file: UploadedImageFile | undefined, dto: UploadMediaRequest, user: TokenPayload, signal: AbortSignal) {
    const suppliedName = dto.name ?? file?.originalname ?? '';
    const originalName = path.win32.basename(path.posix.basename(suppliedName));
    if (!file?.path || !originalName || originalName === '.' || originalName === '..') {
      throw Err.BadRequest('api.photosFileRequired');
    }

    const shelfId = await this.shelfAccess.resolveShelfId(user, dto.shelfId);
    // RAW and HEIF metadata fallback depends on the extension. Multer generates extensionless names.
    let stagedPath = file.path;
    if (requiresImageDerivative(originalName)) {
      stagedPath += path.extname(originalName);
      await fs.promises.rename(file.path, stagedPath);
    }
    const hash = await hashFile(stagedPath, 'sha256', signal);
    const capturedAt = dto.capturedAt
      ? new Date(dto.capturedAt)
      : isSupportedVideo(originalName)
        ? null
        : await extractCapturedAt(stagedPath);

    const commit = async () => {
      signal.throwIfAborted();
      await this.shelfAccess.assert(user, shelfId, 'edit');
      return this.commitUpload(
        { shelfId, originalName, filePath: stagedPath, size: file.size, hash, capturedAt, ownerId: user.sub },
        dto.conflict,
        signal
      );
    };

    // Renames can claim another stem. Keep them, companions, transfers and purges exclusive.
    const shelf = `gallery-upload:${shelfId}`;
    if (dto.conflict || getFileMimeType(originalName) !== 'image/jpeg' || !canProcessExtraJpeg()) {
      return locks.request(shelf, { signal }, commit);
    }

    // At most two independent JPEGs per shelf. A duplicate can arrive under a different name.
    const stem = getStemKey('', originalName);
    const run = () =>
      locks.request(`${shelf}:first`, { ifAvailable: true }, (slot) =>
        slot ? commit() : locks.request(`${shelf}:second`, { signal }, commit)
      );
    return locks.request(shelf, { mode: 'shared', signal }, () =>
      locks.request(`${shelf}:hash:${hash}`, { signal }, () => locks.request(`${shelf}:stem:${stem}`, { signal }, run))
    );
  }

  private async commitUpload(
    input: Omit<AttachFileInput, 'stemKey' | 'modifiedAt'>,
    conflict: UploadMediaRequest['conflict'],
    signal: AbortSignal
  ) {
    const { shelfId, hash, capturedAt } = input;
    let { originalName } = input;
    let target = await this.resolveUploadTarget(shelfId, originalName, capturedAt ?? null);
    const collision = isSupportedMedia(originalName)
      ? await this.prisma.media.findUnique({
          where: { shelfId_stemKey: { shelfId, stemKey: target.stemKey } },
          select: {
            deletedAt: true,
            files: {
              orderBy: [{ displayable: 'desc' }, { createdAt: 'asc' }],
              select: { originalName: true, displayable: true, available: true, hash: true },
            },
          },
        })
      : null;
    const exactDuplicate = collision?.files.some((candidate) => candidate.hash === hash);
    const existingMain = collision?.files.find((candidate) => candidate.displayable);
    const pairedVideo = existingMain && isSupportedVideo(originalName) && !isSupportedVideo(existingMain.originalName);
    // A camera's RAW and processed image share a stem, even if the RAW has no readable preview.
    const images = collision?.files.filter((file) => isSupportedImage(file.originalName));
    const rawPair =
      !collision?.deletedAt &&
      images?.length === 1 &&
      images[0].available &&
      isRawPair(images[0].originalName, originalName);
    if (collision && !exactDuplicate && !pairedVideo && !rawPair) {
      if (!conflict) {
        throw Err.Conflict('api.photosUploadCollision');
      }
      if (conflict !== 'rename') {
        throw Err.Conflict('api.photosUploadCannotReplace');
      }
      const relativeDirectory = path.relative(resolveStorageShelfPath(shelfId), target.directory);
      for (let index = 1; ; index += 1) {
        const candidateName = numberedFilename(originalName, index);
        const candidateStemKey = getStemKey(relativeDirectory, candidateName);
        const exists = await this.stemOccupied(shelfId, candidateStemKey);
        if (!exists && !fs.existsSync(path.join(target.directory, candidateName))) {
          originalName = candidateName;
          target = { ...target, stemKey: candidateStemKey };
          break;
        }
      }
    }
    const duplicate = await this.findDuplicate(shelfId, hash, MEDIA_SUMMARY_SELECT);
    if (duplicate) return this.toGalleryImageResponse(duplicate.media);

    signal.throwIfAborted();
    await fs.promises.mkdir(target.directory, { recursive: true });
    const filePath = await this.writeUniqueFile(target.directory, originalName, input.filePath);

    let result;
    try {
      signal.throwIfAborted();
      const fileStats = await fs.promises.stat(filePath, { bigint: true });
      result = await this.attachFile(
        {
          ...input,
          filePath,
          originalName,
          stemKey: target.stemKey,
          capturedAt: target.capturedAt,
          modifiedAt: fileStats.mtime,
          fileVersion: mediaFileVersion(fileStats),
        },
        MEDIA_SUMMARY_SELECT,
        signal
      );
    } catch (error) {
      await fs.promises.rm(filePath, { force: true });
      throw error;
    }

    if (result.promoted) await this.albumService.refreshCapturedAtForMedia([result.media.id]);
    return this.toGalleryImageResponse(result.media);
  }

  private async writeUniqueFile(dirPath: string, fileName: string, sourcePath: string) {
    for (let index = 0; ; index += 1) {
      const candidate = path.join(dirPath, numberedFilename(fileName, index));

      try {
        await fs.promises.copyFile(sourcePath, candidate, fs.constants.COPYFILE_EXCL);
        return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }
    }
  }

  private async prepareDisplayableAssets(input: AttachFileInput, fallbackCapturedAt: Date) {
    const { filePath, shelfId, hash } = input;
    const video = isSupportedVideo(filePath);
    const capturedAt = input.capturedAt ?? (video ? null : await extractCapturedAt(filePath));
    const thumbnailPath = getStoredThumbnailPathForMedia({
      shelfId,
      hash,
      capturedAt: capturedAt ?? fallbackCapturedAt,
    });
    let metadata: AssetMetadata = { mediaType: 'image' };
    if (video) {
      try {
        metadata = await probeVideo(filePath);
      } catch (error) {
        this.logDerivativeFailure(filePath, 'probe video metadata', error);
        metadata = { mediaType: 'video' };
      }
    }

    try {
      await this.assets.generate({ mediaPath: filePath, thumbnailPath });
      return { thumbnailPath, capturedAt, metadata };
    } catch (error) {
      this.logDerivativeFailure(filePath, 'create media derivatives', error);
      return video ? { thumbnailPath: null, capturedAt, metadata } : null;
    }
  }

  private logDerivativeFailure(filePath: string, operation: string, error: unknown) {
    this.logger.warn(`Could not ${operation} for ${path.basename(filePath)}${formatErrorCode(error)}.`);
  }

  private async prepareAttachment(input: AttachFileInput, existing: Pick<Media, 'capturedAt' | 'metadata'> | null) {
    const { filePath, originalName, hash, size, modifiedAt } = input;
    const storedPath = getStoredMediaPath(filePath);
    const createdAt = new Date();
    const fallbackCapturedAt = existing?.capturedAt ?? input.capturedAt ?? createdAt;
    const assets = isSupportedMedia(originalName)
      ? await this.prepareDisplayableAssets(input, fallbackCapturedAt)
      : null;
    const fileData = {
      originalName,
      path: storedPath,
      hash,
      size,
      modifiedAt,
      fileVersion: input.fileVersion ?? null,
      available: true,
      displayable: assets !== null,
    };
    // Both rescans and late-arriving main files preserve a manually edited capture date.
    const main = {
      path: storedPath,
      hash,
      thumbnailPath: assets?.thumbnailPath ?? null,
      capturedAt:
        existing && asStoredMetadata(existing.metadata).captureDateEdited
          ? existing.capturedAt
          : (assets?.capturedAt ?? fallbackCapturedAt),
      metadata: withAssetMetadata(existing?.metadata, assets?.metadata),
    };
    return { assets, fileData, main, createdAt };
  }

  private findDuplicate<T extends Prisma.MediaSelect>(shelfId: string, hash: string, select: T) {
    return this.prisma.mediaFile.findFirst({
      where: { hash, media: { shelfId } },
      select: { media: { select } },
    });
  }

  // Registers an on-disk file and attaches it to the media item sharing its stem, creating one if needed.
  private async attachFile<T extends Prisma.MediaSelect>(input: AttachFileInput, select: T, signal?: AbortSignal) {
    const { ownerId, shelfId, originalName, stemKey } = input;

    for (let attempt = 0; ; attempt += 1) {
      const existing = await this.prisma.media.findUnique({
        where: { shelfId_stemKey: { shelfId, stemKey } },
        select: { ...MEDIA_ASSET_SELECT, path: true, metadata: true },
      });
      const { assets, fileData, main, createdAt } = await this.prepareAttachment(input, existing);
      signal?.throwIfAborted();
      const preferProcessed = !!existing && isRawImage(existing.path) && isRawPair(existing.path, originalName);
      const promoted = assets !== null && (!existing?.thumbnailPath || preferProcessed) && !existing?.derivativeDueAt;
      const role = storedComponentRole(originalName, !existing || promoted);
      const file = { ...fileData, role };

      if (existing) {
        const demote = promoted
          ? {
              where: { path: existing.path },
              data: { role: storedComponentRole(path.posix.basename(existing.path), false) },
            }
          : undefined;
        const media = await this.prisma.media.update({
          where: { id: existing.id },
          data: { files: { create: file, updateMany: demote }, ...(promoted && main) },
          select,
        });

        return { media, finalized: false, promoted };
      }

      try {
        const media = await this.prisma.media.create({
          data: { ...main, stemKey, createdAt, ownerId, shelfId, files: { create: file } },
          select,
        });

        // After a failed video thumbnail attempt, finalization can still recover an existing thumbnail.
        return { media, finalized: assets?.thumbnailPath !== null, promoted: false };
      } catch (error) {
        // A concurrent upload with the same stem created the media first; retry as an attach.
        if (attempt > 0 || !isUniqueConflict(error)) throw error;
      }
    }
  }

  manifestMain(
    input: {
      shelfId: string;
      capturedAt: Date;
      captureDateEdited?: boolean;
    },
    main: ManifestFileInput
  ) {
    const storedPath = getStoredMediaPath(main.filePath);
    const supported = isSupportedMedia(main.originalName);
    const video = isSupportedVideo(main.originalName);
    return {
      path: storedPath,
      hash: main.hash,
      stemKey: getStemKeyForStoredPath(storedPath, input.shelfId),
      derivativeDueAt: supported ? new Date() : null,
      capturedAt: input.capturedAt,
      metadata: withAssetMetadata(
        input.captureDateEdited ? { captureDateEdited: true } : null,
        supported ? { mediaType: video ? 'video' : 'image' } : undefined
      ),
    };
  }

  manifestFile(component: ManifestFileInput, fileVersion: string) {
    return {
      originalName: component.originalName,
      path: getStoredMediaPath(component.filePath),
      hash: component.hash,
      size: component.size,
      modifiedAt: component.modifiedAt,
      fileVersion,
      available: true,
      displayable:
        component.role === 'main' ? isSupportedVideo(component.originalName) : isSupportedMedia(component.originalName),
      role: component.role,
    };
  }

  async prepareMediaManifest(input: {
    shelfId: string;
    capturedAt: Date;
    captureDateEdited?: boolean;
    files: ManifestFileInput[];
  }) {
    const main = input.files.find((component) => component.role === 'main');
    if (!main) throw new Error('Media manifest must contain a main file.');
    return {
      ...this.manifestMain(input, main),
      files: await Promise.all(
        input.files.map(async (component) =>
          this.manifestFile(component, mediaFileVersion(await fs.promises.lstat(component.filePath, { bigint: true })))
        )
      ),
    };
  }

  async indexScannedFile(input: IndexScannedFileInput) {
    if (!input.existingFileId && !input.mediaId) {
      // Scans need only the ID. Loading the whole summary reads the shelf and all companions per file.
      const idOnly = { id: true } as const;
      const duplicate = await this.findDuplicate(input.shelfId, input.hash, idOnly);
      if (duplicate) return { duplicate: true, mediaId: duplicate.media.id };
      const { media, finalized, promoted } = await this.attachFile(input, idOnly);
      if (promoted) await this.albumService.refreshCapturedAtForMedia([media.id]);
      return { duplicate: false, mediaId: media.id, finalized };
    }

    const select = { ...MEDIA_SCAN_SELECT, metadata: true } satisfies Prisma.MediaSelect;
    const existing = input.existingFileId
      ? await this.prisma.mediaFile.findUniqueOrThrow({
          where: { id: input.existingFileId },
          select: { path: true, media: { select } },
        })
      : null;
    const media =
      existing?.media ?? (await this.prisma.media.findUniqueOrThrow({ where: { id: input.mediaId }, select }));
    const { assets, fileData, main } = await this.prepareAttachment(input, media);
    const isMain = existing
      ? media.path === existing.path
      : media.hash === input.hash || (!media.thumbnailPath && !media.derivativeDueAt);
    const role = storedComponentRole(input.originalName, isMain);
    const mediaData = isMain ? { ...main, stemKey: input.stemKey, derivativeDueAt: null } : {};
    await this.prisma.$transaction([
      input.existingFileId
        ? this.prisma.mediaFile.update({ where: { id: input.existingFileId }, data: { ...fileData, role } })
        : this.prisma.mediaFile.create({ data: { ...fileData, role, mediaId: media.id } }),
      ...(isMain || !existing ? [this.prisma.media.update({ where: { id: media.id }, data: mediaData })] : []),
    ]);

    if (isMain && assets?.capturedAt) {
      await this.albumService.refreshCapturedAtForMedia([media.id]);
    }
    return { duplicate: false, mediaId: media.id };
  }

  async finalizeScannedMedia(shelfId: string, mediaIds: ReadonlySet<string>, unavailableIds: ReadonlySet<string>) {
    if (!mediaIds.size) {
      return;
    }

    const media = await this.prisma.media.findMany({
      where: { shelfId, id: { in: [...mediaIds] } },
      select: {
        ...MEDIA_SCAN_SELECT,
        files: {
          where: { available: true },
          orderBy: [{ displayable: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, path: true, hash: true, originalName: true, displayable: true, role: true },
        },
      },
    });

    // A retry must still see the missing files as changes if promoting their replacements fails.
    await this.prisma.$transaction([
      ...(unavailableIds.size
        ? [this.prisma.mediaFile.updateMany({ where: { id: { in: [...unavailableIds] } }, data: { available: false } })]
        : []),
      ...media.flatMap((item) => {
        const files = item.files.filter((file) => !unavailableIds.has(file.id));
        const main = files.find((file) => file.path === item.path) ?? files[0];
        if (!main) {
          return [
            this.prisma.media.update({
              where: { id: item.id },
              data: { thumbnailPath: null, derivativeDueAt: null },
            }),
          ];
        }

        const expectedThumbnailPath = main.displayable
          ? getStoredThumbnailPathForMedia({ shelfId, capturedAt: item.capturedAt, hash: main.hash })
          : null;
        const thumbnailPath =
          expectedThumbnailPath && fs.existsSync(resolveStoredThumbnailPath(expectedThumbnailPath))
            ? expectedThumbnailPath
            : item.path === main.path && item.hash === main.hash
              ? item.thumbnailPath
              : null;
        return [
          ...files.flatMap((file) => {
            const role = storedComponentRole(file.originalName, file.path === main.path);
            return role === file.role ? [] : [this.prisma.mediaFile.update({ where: { id: file.id }, data: { role } })];
          }),
          this.prisma.media.update({
            where: { id: item.id },
            data: {
              path: main.path,
              hash: main.hash,
              stemKey: getStemKeyForStoredPath(main.path, shelfId),
              ...(item.derivativeDueAt && item.path === main.path && item.hash === main.hash
                ? {}
                : { thumbnailPath: main.displayable ? thumbnailPath : null, derivativeDueAt: null }),
            },
          }),
        ];
      }),
    ]);
  }

  async findOne(id: string, user: TokenPayload): Promise<GalleryImageResponse> {
    const photo = await this.prisma.media.findUnique({
      where: { id },
      select: { ...MEDIA_SUMMARY_SELECT, shelfId: true, deletedAt: true },
    });
    return this.toGalleryImageResponse(await this.requirePhoto(photo, user));
  }

  private async readImageDetails(shelfId: string, storedPath: string): Promise<Partial<MediaFileInfoResponse>> {
    using scope = new FileScope(environment.storagePath);
    let filePath: string;
    try {
      filePath = scope.storedFile(shelfId, storedPath).path;
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      return {};
    }

    const details: Partial<MediaFileInfoResponse> = {};

    try {
      const { width, height } = await readImageDimensions(filePath, storedPath);
      if (width && height) {
        details.width = width;
        details.height = height;
      }
    } catch {
      // Unreadable images just have no dimensions.
    }

    try {
      const exif = await parseExif(
        filePath,
        {
          pick: [
            'Make',
            'Model',
            'LensModel',
            'ISO',
            'FNumber',
            'ExposureTime',
            'FocalLength',
            0x0001,
            0x0002,
            0x0003,
            0x0004,
          ],
        },
        storedPath
      );
      const camera = [exif?.Make, exif?.Model].filter((part) => typeof part === 'string' && part.trim()).join(' ');
      const numberOrUndefined = (value: unknown) =>
        typeof value === 'number' && Number.isFinite(value) ? value : undefined;

      details.camera = camera || undefined;
      details.lens = typeof exif?.LensModel === 'string' ? exif.LensModel : undefined;
      details.iso = numberOrUndefined(exif?.ISO);
      details.aperture = numberOrUndefined(exif?.FNumber);
      details.exposureTime = numberOrUndefined(exif?.ExposureTime);
      details.focalLength = numberOrUndefined(exif?.FocalLength);

      details.latitude = numberOrUndefined(exif?.latitude);
      details.longitude = numberOrUndefined(exif?.longitude);
    } catch {
      // Files without EXIF just have no camera details.
    }

    return details;
  }

  async findInfo(id: string, user: TokenPayload): Promise<MediaInfoResponse> {
    const media = await this.requirePhoto(
      await this.prisma.media.findUnique({
        where: { id },
        select: {
          shelfId: true,
          shelf: { select: { name: true } },
          path: true,
          createdAt: true,
          capturedAt: true,
          deletedAt: true,
          metadata: true,
          files: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        },
      }),
      user
    );
    const fileInfos = await Promise.all(
      media.files.map(async (file): Promise<MediaFileInfoResponse> => ({
        id: file.id,
        originalName: file.originalName,
        extension: getFileExtension(file.originalName),
        mimeType: getFileMimeType(file.originalName),
        size: Number(file.size),
        hash: file.hash,
        path: file.path,
        displayable: file.displayable,
        isMain: file.path === media.path,
        modifiedAt: file.modifiedAt,
        available: file.available,
        createdAt: file.createdAt,
        ...(isSupportedVideo(file.originalName)
          ? getStoredVideoDetails(media.metadata)
          : file.available && file.displayable
            ? await this.readImageDetails(media.shelfId, file.path)
            : {}),
      }))
    );

    return {
      id,
      shelfId: media.shelfId,
      shelfName: media.shelf.name,
      access: media.access,
      capturedAt: media.capturedAt,
      createdAt: media.createdAt,
      deletedAt: media.deletedAt,
      previewRevision: this.assets.activePreviewRevision,
      files: fileInfos.sort((left, right) => Number(right.isMain) - Number(left.isMain)),
    };
  }

  private async resolveComponent(id: string, user: TokenPayload, fileId?: string) {
    // Read the requested component and current membership together on every thumbnail, preview and range request.
    type Component = Pick<MediaFile, 'path' | 'hash' | 'originalName' | 'fileVersion' | 'size'>;
    type Row = Pick<Media, 'shelfId' | 'thumbnailPath'> & {
      ownerId: string | null;
      access: ShelfAccessLevel | null;
      mainHash: string;
    } & (Component | { path: null });
    const component = fileId ? Prisma.sql`f.id = ${fileId}` : Prisma.sql`f.path = m.path AND f.hash = m.hash`;
    const [file] = await this.prisma.$queryRaw<Row[]>`
      SELECT m."shelfId", m."thumbnailPath", m.hash AS "mainHash", s."ownerId", sm.access,
             f.path, f.hash, f."originalName", f."fileVersion", f.size
      FROM "Media" m
      LEFT JOIN "Shelf" s ON s.id = m."shelfId" AND s."deletedAt" IS NULL
      LEFT JOIN "ShelfMember" sm ON sm."shelfId" = s.id AND sm."userId" = ${user.sub}
      LEFT JOIN "MediaFile" f ON f."mediaId" = m.id AND f.available AND ${component}
      WHERE m.id = ${id} LIMIT 1`;
    if (!file) throw Err.NotFound('api.photosErrorNotFound');
    if (file.ownerId === null) throw Err.NotFound('api.shelvesErrorNotFound');
    this.shelfAccess.requireAccess(user, file.ownerId, file.access ?? undefined);
    if (file.path === null) throw Err.NotFound('api.photosErrorNotFound');
    const { shelfId, mainHash, thumbnailPath } = file;
    return {
      ...file,
      name: fileId ? file.originalName : path.posix.basename(file.path),
      thumbnailPath: thumbnailPath && matchesThumbnail(shelfId, mainHash, thumbnailPath) ? thumbnailPath : null,
    };
  }

  async findImage(id: string, user: ViewerUser, response: Response, fileId?: string) {
    const file = await this.resolveComponent(id, user, fileId);
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.shelfId, file.path);
    assertViewerVersion(user, entry.stats);
    return await createStreamableFile(entry.path, response, file.name);
  }

  async createViewerToken(id: string, user: TokenPayload, fileId?: string) {
    const file = await this.resolveComponent(id, user, fileId);
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.shelfId, file.path);
    return { token: signViewerToken(this.jwtService, user, entry.stats, { kind: 'media', mediaId: id, fileId }) };
  }

  async findPreview(id: string, user: ViewerUser) {
    const file = await this.resolveComponent(id, user);
    if (!isSupportedMedia(file.name)) throw Err.NotFound('api.photosErrorNotFound');
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.shelfId, file.path);
    assertViewerVersion(user, entry.stats);
    if (!(await verifiedMediaVersion(entry.path, file))) throw Err.NotFound('api.photosErrorNotFound');
    if (this.assets.settings.previewsEnabled) {
      if (!file.thumbnailPath) throw Err.NotFound('api.photosErrorNotFound');
      const preview = await this.assets.preview(entry.path, file.name, file.thumbnailPath);
      if (preview) return preview;
    }
    const handle = await fs.promises.open(entry.path);
    return new StreamableFile(handle.createReadStream(), { type: getFileMimeType(file.name) });
  }

  async findThumbnail(id: string, user: TokenPayload) {
    const { thumbnailPath } = await this.resolveComponent(id, user);
    if (!thumbnailPath) throw Err.NotFound('api.photosThumbnailErrorNotFound');
    return this.assets.stream('thumbnails', thumbnailPath, 'image/jpeg');
  }
}
