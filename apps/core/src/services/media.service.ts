import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import {
  API_PREFIX_PATH,
  galleryRowKey,
  getFileExtension,
  getFileMimeType,
  mediaPath,
  numberedFilename,
  storedComponentRole,
  uniqueIds,
  isCaptureOffset,
  isGalleryDate,
  requiredTrashAccess,
  isSupportedMedia,
  isSupportedVideo,
} from '@repo/shared/common';
import {
  Prisma,
  type ChangeCaptureDateRequest,
  type UploadMediaRequest,
  type FindGalleryImagesRequest,
  type GalleryImageResponse,
  type GroupAccessLevel,
  type Media,
  type MediaFile,
  type TrashActionRequest,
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
  getStoredMediaPath,
  getStemKeyForStoredPath,
  getStemKey,
  getStoredThumbnailPathForMedia,
  getUploadDirectory,
  hashFile,
  matchesThumbnail,
  mediaContentVersion,
  mediaFileVersion,
  type DerivativeAssetPath,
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
import { GroupAccessService } from './group-access.service';
import { resolveStorageGroupPath } from '@/common/group-path';
import { JwtService } from '@nestjs/jwt';
import { assertViewerVersion, signViewerToken, type ViewerUser } from '@/common/viewer-token';
import { DeviceMediaService } from './device-media.service';
import { GalleryPurgeService } from './gallery-purge.service';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';

const MEDIA_SUMMARY_SELECT = {
  id: true,
  path: true,
  updatedAt: true,
  files: { select: { role: true, hash: true, available: true } },
  createdAt: true,
  capturedAt: true,
  metadata: true,
  thumbnailPath: true,
  derivativeDueAt: true,
  group: { select: { id: true, name: true } },
} satisfies Prisma.MediaSelect;

export type UploadedImageFile = Pick<Express.Multer.File, 'path' | 'originalname' | 'size'>;

type MediaSummary = Prisma.MediaGetPayload<{ select: typeof MEDIA_SUMMARY_SELECT }>;

type AttachFileInput = {
  ownerId: string;
  groupId: string;
  filePath: string;
  originalName: string;
  stemKey: string;
  hash: string;
  size: number;
  modifiedAt: Date;
  fileVersion?: string;
  capturedAt?: Date | null;
};

type ManifestFileInput = Pick<AttachFileInput, 'filePath' | 'originalName' | 'hash' | 'size'> & {
  role: string;
  modifiedAt?: Date;
};

type IndexScannedFileInput = Omit<AttachFileInput, 'capturedAt'> & {
  existingFileId?: string;
  mediaId?: string;
};

type AssetMetadata = { mediaType: 'image' } | VideoAssetMetadata;

const withAssetMetadata = (metadata: unknown, assetMetadata?: AssetMetadata): Prisma.InputJsonObject | undefined => {
  const next = { ...asStoredMetadata(metadata) } as Record<string, unknown>;
  if (assetMetadata) {
    delete next.mediaType;
    delete next.duration;
    delete next.width;
    delete next.height;
    Object.assign(next, assetMetadata);
  }
  return Object.keys(next).length ? (next as Prisma.InputJsonObject) : undefined;
};

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly albumService: AlbumService,
    private readonly jwtService: JwtService,
    private readonly groupAccess: GroupAccessService,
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
    const ids = await this.editablePhotoIds(dto.photoIds, user);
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
    const albums = await this.albumService.findGalleryAlbums(db, ids('album'));
    const tiles = [
      ...photos.map((photo) => {
        const item = this.toGalleryImageResponse(photo);
        if (includeMainSizes) {
          const main = photo.files.find((file) => file.path === photo.path && file.role === 'main' && file.available);
          if (main) item.mainSize = Number(main.size);
        }
        return { item, path: photo.derivativeDueAt ? null : photo.thumbnailPath };
      }),
      ...albums.map((album) => ({
        item: this.albumService.toGalleryItemResponse(album),
        path: album.derivativeDueAt ? null : album.thumbnailPath,
      })),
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
    const base = API_PREFIX_PATH + mediaPath(media.id);
    const imagePath = base + '/file';
    const revision = this.assets.activePreviewRevision;
    return {
      id: media.id,
      type: 'photo',
      name: path.posix.basename(media.path),
      version: media.updatedAt.toISOString(),
      contentVersion: mediaContentVersion(media.files),
      incomplete: media.files.some((file) => !file.available),
      imagePath,
      previewPath: revision === undefined ? imagePath : `${base}/preview?v=${revision}`,
      thumbnailPath: media.thumbnailPath ? this.assets.thumbnailUrl(media.id) : undefined,
      thumbnailPending: Boolean(media.derivativeDueAt && !media.deletedAt),
      groupId: media.group.id,
      groupName: media.group.name,
      displayable: Boolean(media.thumbnailPath) || asStoredMetadata(media.metadata).mediaType === 'video',
      ...getStoredVideoDetails(media.metadata),
      sidecarCount: Math.max(media.files.length - 1, 0),
      capturedAt: media.capturedAt,
      createdAt: media.createdAt,
    };
  }

  private async requirePhoto<T extends { groupId: string }>(photo: T | null, user: TokenPayload) {
    if (!photo) throw Err.NotFound('api.photosErrorNotFound');
    const access = await this.groupAccess.assert(user, photo.groupId);
    return { ...photo, access };
  }

  private async editablePhotoIds(photoIds: string[], user: TokenPayload) {
    const ids = uniqueIds(photoIds);
    const photos = await this.prisma.media.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { groupId: true },
    });
    if (photos.length !== ids.length) throw Err.BadRequest('api.photosPhotosMissing');
    await this.groupAccess.assertMany(user, [...new Set(photos.map((photo) => photo.groupId))], 'edit');
    return ids;
  }

  async trash(photoIds: string[], user: TokenPayload) {
    const ids = await this.editablePhotoIds(photoIds, user);
    const where = { deletedAt: null, group: this.groupAccess.accessibleGroupFilter(user, 'edit') };
    return { count: await this.setDeletedAt(ids, where, new Date()) };
  }

  async changeTrash(scope: Prisma.MediaWhereInput, action: TrashActionRequest['action'], user: TokenPayload) {
    const group = this.groupAccess.accessibleGroupFilter(user, requiredTrashAccess('photo', action));
    const where = { ...scope, group };
    let count = 0;
    for (;;) {
      const photos = await this.prisma.media.findMany({
        where,
        select: { id: true, groupId: true, deletedAt: true },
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

  private async resolveUploadTarget(groupId: string, originalName: string, capturedAt: Date | null) {
    const stem = getStemKey('', originalName);

    if (!capturedAt) {
      // Only a unique filename stem can resolve an undated companion across months.
      const matchingMedia = await this.prisma.$queryRaw<Pick<Media, 'path' | 'stemKey' | 'capturedAt'>[]>`
        SELECT path, "stemKey", "capturedAt" FROM "Media"
        WHERE "groupId" = ${groupId} AND "deletedAt" IS NULL
          AND split_part("stemKey", '/', -1) = ${stem}
          AND starts_with(path, ${groupId + '/_media/'})
        LIMIT 2`;

      if (matchingMedia.length === 1) {
        const match = matchingMedia[0];
        return {
          directory: path.dirname(resolveStoredMediaPath(groupId, match.path)),
          stemKey: match.stemKey,
          capturedAt: match.capturedAt,
        };
      }
    }

    const resolvedCapturedAt = capturedAt ?? new Date();
    const directory = getUploadDirectory(groupId, resolvedCapturedAt);
    return {
      directory,
      stemKey: getStemKey(path.relative(resolveStorageGroupPath(groupId), directory), originalName),
      capturedAt: resolvedCapturedAt,
    };
  }

  async create(file: UploadedImageFile | undefined, dto: UploadMediaRequest, user: TokenPayload, signal: AbortSignal) {
    const suppliedName = file?.originalname ?? '';
    const originalName = path.win32.basename(path.posix.basename(suppliedName));
    if (!file?.path || !originalName || originalName === '.' || originalName === '..') {
      throw Err.BadRequest('api.photosFileRequired');
    }

    const groupId = await this.groupAccess.resolveGroupId(user, dto.groupId);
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

    // Stage and hash concurrently, then resolve names and duplicates against earlier commits in this group.
    return locks.request(`gallery-upload:${groupId}`, { signal }, async () => {
      await this.groupAccess.assert(user, groupId, 'edit');
      return this.commitUpload(
        { groupId, originalName, filePath: stagedPath, size: file.size, hash, capturedAt, ownerId: user.sub },
        dto.conflict,
        signal
      );
    });
  }

  private async commitUpload(
    input: Omit<AttachFileInput, 'stemKey' | 'modifiedAt'>,
    conflict: UploadMediaRequest['conflict'],
    signal: AbortSignal
  ) {
    const { groupId, hash, capturedAt } = input;
    let { originalName } = input;
    let target = await this.resolveUploadTarget(groupId, originalName, capturedAt ?? null);
    const collision = isSupportedMedia(originalName)
      ? await this.prisma.media.findUnique({
          where: { groupId_stemKey: { groupId, stemKey: target.stemKey } },
          select: {
            id: true,
            files: {
              orderBy: [{ displayable: 'desc' }, { createdAt: 'asc' }],
              select: { originalName: true, displayable: true, hash: true },
            },
          },
        })
      : null;
    const exactDuplicate = collision?.files.some((candidate) => candidate.hash === hash);
    const existingMain = collision?.files.find((candidate) => candidate.displayable);
    const isPairWithExistingImage =
      existingMain && isSupportedVideo(originalName) && !isSupportedVideo(existingMain.originalName);
    if (collision && !exactDuplicate && !isPairWithExistingImage) {
      if (!conflict) {
        throw Err.Conflict('api.photosUploadCollision');
      }
      if (conflict !== 'rename') {
        throw Err.Conflict('api.photosUploadCannotReplace');
      }
      const relativeDirectory = path.relative(resolveStorageGroupPath(groupId), target.directory);
      for (let index = 1; ; index += 1) {
        const candidateName = numberedFilename(originalName, index);
        const candidateStemKey = getStemKey(relativeDirectory, candidateName);
        const exists = await this.prisma.media.findUnique({
          where: { groupId_stemKey: { groupId, stemKey: candidateStemKey } },
          select: { id: true },
        });
        if (!exists && !fs.existsSync(path.join(target.directory, candidateName))) {
          originalName = candidateName;
          target = { ...target, stemKey: candidateStemKey };
          break;
        }
      }
    }
    const duplicate = await this.findDuplicate(groupId, hash, MEDIA_SUMMARY_SELECT);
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

  private async prepareDisplayableAssets(
    filePath: string,
    input: Omit<DerivativeAssetPath, 'capturedAt'> & {
      capturedAtHint?: Date | null;
      fallbackCapturedAt: Date;
    }
  ) {
    const video = isSupportedVideo(filePath);
    const capturedAt = input.capturedAtHint ?? (video ? null : await extractCapturedAt(filePath));
    const asset = {
      groupId: input.groupId,
      hash: input.hash,
      capturedAt: capturedAt ?? input.fallbackCapturedAt,
    };
    const thumbnailPath = getStoredThumbnailPathForMedia(asset);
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
      return { thumbnailPath, capturedAt, resolvedCapturedAt: asset.capturedAt, metadata };
    } catch (error) {
      this.logDerivativeFailure(filePath, 'create media derivatives', error);
      return video ? { thumbnailPath: null, capturedAt, resolvedCapturedAt: asset.capturedAt, metadata } : null;
    }
  }

  private logDerivativeFailure(filePath: string, operation: string, error: unknown) {
    this.logger.warn(`Could not ${operation} for ${path.basename(filePath)}${formatErrorCode(error)}.`);
  }

  private async prepareAttachment(input: AttachFileInput, fallbackCapturedAt: Date) {
    const { filePath, originalName, hash, groupId, size, modifiedAt } = input;
    const storedPath = getStoredMediaPath(filePath);
    const assets = isSupportedMedia(originalName)
      ? await this.prepareDisplayableAssets(filePath, {
          groupId,
          hash,
          capturedAtHint: input.capturedAt,
          fallbackCapturedAt,
        })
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
    return { assets, fileData };
  }

  private findDuplicate<T extends Prisma.MediaSelect>(groupId: string, hash: string, select: T) {
    return this.prisma.mediaFile.findFirst({
      where: { hash, media: { groupId } },
      select: { media: { select } },
    });
  }

  // Registers an on-disk file and attaches it to the media item sharing its stem, creating one if needed.
  private async attachFile<T extends Prisma.MediaSelect>(input: AttachFileInput, select: T, signal?: AbortSignal) {
    const { ownerId, groupId, hash, originalName, stemKey, capturedAt } = input;

    for (let attempt = 0; ; attempt += 1) {
      const existing = await this.prisma.media.findUnique({
        where: { groupId_stemKey: { groupId, stemKey } },
        select: {
          id: true,
          createdAt: true,
          capturedAt: true,
          metadata: true,
          thumbnailPath: true,
          derivativeDueAt: true,
        },
      });
      const createdAt = existing?.createdAt ?? new Date();
      const fallbackCapturedAt = existing?.capturedAt ?? createdAt;
      const { assets, fileData } = await this.prepareAttachment(input, fallbackCapturedAt);
      signal?.throwIfAborted();
      const promote = assets !== null && !existing?.thumbnailPath && !existing?.derivativeDueAt;
      const role = storedComponentRole(originalName, !existing || promote);
      const file = { ...fileData, role };

      if (existing) {
        // The main file is the first displayable one; a later displayable file only takes over from a non-displayable main.
        const media = await this.prisma.media.update({
          where: { id: existing.id },
          data: {
            files: { create: file },
            ...(promote
              ? {
                  path: fileData.path,
                  hash,
                  thumbnailPath: assets.thumbnailPath,
                  capturedAt: asStoredMetadata(existing.metadata).captureDateEdited
                    ? existing.capturedAt
                    : assets.resolvedCapturedAt,
                  metadata: withAssetMetadata(existing.metadata, assets.metadata),
                }
              : {}),
          },
          select,
        });

        return { media, finalized: false, promoted: promote };
      }

      try {
        const media = await this.prisma.media.create({
          data: {
            path: fileData.path,
            hash,
            stemKey,
            thumbnailPath: assets?.thumbnailPath ?? null,
            capturedAt: assets?.resolvedCapturedAt ?? capturedAt ?? createdAt,
            createdAt,
            metadata: withAssetMetadata(null, assets?.metadata),
            ownerId,
            groupId,
            files: { create: file },
          },
          select,
        });

        // After a failed video thumbnail attempt, finalization can still recover an existing thumbnail.
        return { media, finalized: assets?.thumbnailPath !== null, promoted: false };
      } catch (error) {
        // A concurrent upload with the same stem created the media first; retry as an attach.
        if (attempt === 0 && (error as { code?: string }).code === 'P2002') {
          continue;
        }

        throw error;
      }
    }
  }

  async prepareMediaManifest(input: {
    groupId: string;
    capturedAt: Date;
    captureDateEdited?: boolean;
    files: ManifestFileInput[];
  }) {
    const main = input.files.find((component) => component.role === 'main');
    if (!main) {
      throw new Error('Media manifest must contain a main file.');
    }
    const storedPath = getStoredMediaPath(main.filePath);
    const supported = isSupportedMedia(main.originalName);
    const video = isSupportedVideo(main.originalName);
    return {
      path: storedPath,
      hash: main.hash,
      stemKey: getStemKeyForStoredPath(storedPath, input.groupId),
      derivativeDueAt: supported ? new Date() : null,
      capturedAt: input.capturedAt,
      metadata: withAssetMetadata(
        input.captureDateEdited ? { captureDateEdited: true } : null,
        supported ? { mediaType: video ? 'video' : 'image' } : undefined
      ),
      files: await Promise.all(
        input.files.map(async (component) => ({
          originalName: component.originalName,
          path: getStoredMediaPath(component.filePath),
          hash: component.hash,
          size: component.size,
          modifiedAt: component.modifiedAt,
          fileVersion: mediaFileVersion(await fs.promises.lstat(component.filePath, { bigint: true })),
          available: true,
          displayable: component === main ? video : isSupportedMedia(component.originalName),
          role: component.role,
        }))
      ),
    };
  }

  async indexScannedFile(input: IndexScannedFileInput) {
    if (!input.existingFileId && !input.mediaId) {
      // Scans need only the ID. Loading the whole summary reads the group and all companions per file.
      const idOnly = { id: true } as const;
      const duplicate = await this.findDuplicate(input.groupId, input.hash, idOnly);
      if (duplicate) return { duplicate: true, mediaId: duplicate.media.id };
      const { media, finalized, promoted } = await this.attachFile(input, idOnly);
      if (promoted) await this.albumService.refreshCapturedAtForMedia([media.id]);
      return { duplicate: false, mediaId: media.id, finalized };
    }

    const select = {
      id: true,
      path: true,
      hash: true,
      thumbnailPath: true,
      derivativeDueAt: true,
      capturedAt: true,
      metadata: true,
    } satisfies Prisma.MediaSelect;
    const existing = input.existingFileId
      ? await this.prisma.mediaFile.findUniqueOrThrow({
          where: { id: input.existingFileId },
          select: { path: true, media: { select } },
        })
      : null;
    const media =
      existing?.media ?? (await this.prisma.media.findUniqueOrThrow({ where: { id: input.mediaId }, select }));
    const { assets, fileData } = await this.prepareAttachment(input, media.capturedAt);
    const isMain = existing
      ? media.path === existing.path
      : media.hash === input.hash || (!media.thumbnailPath && !media.derivativeDueAt);
    const role = storedComponentRole(input.originalName, isMain);
    const mediaData: Prisma.MediaUpdateInput = isMain
      ? {
          path: fileData.path,
          hash: input.hash,
          stemKey: input.stemKey,
          thumbnailPath: assets?.thumbnailPath ?? null,
          derivativeDueAt: null,
          capturedAt: asStoredMetadata(media.metadata).captureDateEdited
            ? media.capturedAt
            : (assets?.resolvedCapturedAt ?? media.capturedAt),
          metadata: withAssetMetadata(media.metadata, assets?.metadata),
        }
      : {};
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

  async finalizeScannedMedia(groupId: string, mediaIds: ReadonlySet<string>, unavailableIds: ReadonlySet<string>) {
    if (!mediaIds.size) {
      return;
    }

    const media = await this.prisma.media.findMany({
      where: { groupId, id: { in: [...mediaIds] } },
      select: {
        id: true,
        path: true,
        hash: true,
        thumbnailPath: true,
        derivativeDueAt: true,
        capturedAt: true,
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
          ? getStoredThumbnailPathForMedia({ groupId, capturedAt: item.capturedAt, hash: main.hash })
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
              stemKey: getStemKeyForStoredPath(main.path, groupId),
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
      select: { ...MEDIA_SUMMARY_SELECT, groupId: true, deletedAt: true },
    });
    return this.toGalleryImageResponse(await this.requirePhoto(photo, user));
  }

  private async readImageDetails(groupId: string, storedPath: string): Promise<Partial<MediaFileInfoResponse>> {
    using scope = new FileScope(environment.storagePath);
    let filePath: string;
    try {
      filePath = scope.storedFile(groupId, storedPath).path;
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
          ...MEDIA_SUMMARY_SELECT,
          groupId: true,
          deletedAt: true,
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
            ? await this.readImageDetails(media.groupId, file.path)
            : {}),
      }))
    );

    return {
      id,
      groupId: media.groupId,
      groupName: media.group.name,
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
    type Row = Pick<Media, 'groupId' | 'thumbnailPath'> & {
      ownerId: string | null;
      access: GroupAccessLevel | null;
      mainHash: string;
    } & (Component | { path: null });
    const component = fileId ? Prisma.sql`f.id = ${fileId}` : Prisma.sql`f.path = m.path AND f.hash = m.hash`;
    const [file] = await this.prisma.$queryRaw<Row[]>`
      SELECT m."groupId", m."thumbnailPath", m.hash AS "mainHash", g."ownerId", gm.access,
             f.path, f.hash, f."originalName", f."fileVersion", f.size
      FROM "Media" m
      LEFT JOIN "Group" g ON g.id = m."groupId" AND g."deletedAt" IS NULL
      LEFT JOIN "GroupMember" gm ON gm."groupId" = g.id AND gm."userId" = ${user.sub}
      LEFT JOIN "MediaFile" f ON f."mediaId" = m.id AND f.available AND ${component}
      WHERE m.id = ${id} LIMIT 1`;
    if (!file) throw Err.NotFound('api.photosErrorNotFound');
    if (file.ownerId === null) throw Err.NotFound('api.groupsErrorNotFound');
    this.groupAccess.requireAccess(user, file.ownerId, file.access ?? undefined);
    if (file.path === null) throw Err.NotFound('api.photosErrorNotFound');
    const { groupId, mainHash, thumbnailPath } = file;
    return {
      ...file,
      name: fileId ? file.originalName : path.posix.basename(file.path),
      thumbnailPath: thumbnailPath && matchesThumbnail(groupId, mainHash, thumbnailPath) ? thumbnailPath : null,
    };
  }

  async findImage(id: string, user: ViewerUser, response: Response, range?: string, fileId?: string) {
    const file = await this.resolveComponent(id, user, fileId);
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.groupId, file.path);
    assertViewerVersion(user, entry.stats);
    return await createStreamableFile(entry.path, response, range, file.name);
  }

  async createViewerToken(id: string, user: TokenPayload, fileId?: string) {
    const file = await this.resolveComponent(id, user, fileId);
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.groupId, file.path);
    return { token: signViewerToken(this.jwtService, user, entry.stats, { kind: 'media', mediaId: id, fileId }) };
  }

  async findPreview(id: string, user: ViewerUser) {
    const file = await this.resolveComponent(id, user);
    if (!isSupportedMedia(file.name)) throw Err.NotFound('api.photosErrorNotFound');
    using scope = new FileScope(environment.storagePath);
    const entry = scope.storedFile(file.groupId, file.path);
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
    using scope = new FileScope(environment.appDataPath);
    const entry = scope.storedFile('thumbnails', thumbnailPath);
    const handle = await fs.promises.open(entry.path);
    return new StreamableFile(handle.createReadStream(), { type: 'image/jpeg' });
  }
}
