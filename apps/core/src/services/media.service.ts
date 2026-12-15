import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import {
  API_PREFIX_PATH,
  getFileMimeType,
  Prisma,
  uniqueIds,
  type UploadMediaRequest,
  type GalleryImageResponse,
  type MediaBulkActionResponse,
  type MediaFileInfoResponse,
  type MediaInfoResponse,
  type TokenPayload,
} from '@repo/shared/server';
import { locks } from 'node:worker_threads';
import * as fs from 'fs';
import * as path from 'path';
import { Err } from '@/common/api-message';
import {
  asStoredMetadata,
  extractCapturedAt,
  metadataCapturedAt,
  resolveCapturedAt,
  withCapturedAt,
} from '@/common/captured-at';
import {
  ensurePreviewAsset,
  getStoredMediaPath,
  getPreviewOutputPath,
  getStemKeyForStoredPath,
  getStemKey,
  getStoredThumbnailPathForMedia,
  getUploadDirectory,
  getThumbnailOutputPath,
  hashFile,
  type DerivativeAssetPath,
  isSupportedImage,
  isSupportedMedia,
  isSupportedVideo,
  parseExif,
  prepareMediaDerivatives,
  probeVideo,
  readImageDimensions,
  requiresImageDerivative,
  resolveStoredMediaPath,
  resolveStoredThumbnailPath,
  type VideoAssetMetadata,
} from '@/common/media-assets';
import type { Response } from 'express';
import { formatErrorCode, numberedFilename } from '@/common/utils';
import { createStreamableFile } from '@/common/stream-file';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { resolveStorageGroupPath } from '@/common/group-path';
import { JwtService } from '@nestjs/jwt';
import { signViewerToken } from '@/common/viewer-token';
import { DeviceMediaService } from './device-media.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';

export const MEDIA_SUMMARY_SELECT = {
  id: true,
  createdAt: true,
  capturedAt: true,
  metadata: true,
  thumbnailPath: true,
  derivativeDueAt: true,
  group: { select: { id: true, name: true } },
  _count: { select: { files: true } },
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
  capturedAt?: Date | null;
  role?: string;
};

type AttachFileResult = { media: MediaSummary; promoted: boolean };

type DeviceMediaManifestFileInput = {
  filePath: string;
  originalName: string;
  hash: string;
  size: number;
  role: string;
  modifiedAt?: Date;
};

type IndexScannedFileInput = Omit<AttachFileInput, 'capturedAt'> & {
  existingFileId?: string;
  mediaId?: string;
};

type BulkAction = MediaBulkActionResponse['action'];

type AssetMetadata = { mediaType: 'image' } | VideoAssetMetadata;

const storedComponentRole = (originalName: string, main: boolean) =>
  main
    ? 'main'
    : isSupportedVideo(originalName)
      ? 'paired-video'
      : `sidecar:${path.extname(originalName).slice(1).toLowerCase() || 'unknown'}`;

const asFiniteNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const asPositiveInteger = (value: unknown) => {
  const parsed = asFiniteNumber(value);
  return parsed && Number.isInteger(parsed) ? parsed : undefined;
};

const getStoredVideoDetails = (metadata: unknown) => {
  const stored = asStoredMetadata(metadata);
  if (stored.mediaType !== 'video') {
    return {};
  }

  const duration = asFiniteNumber(stored.duration);
  const width = asPositiveInteger(stored.width);
  const height = asPositiveInteger(stored.height);
  return {
    ...(duration !== undefined ? { duration } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
};

const withAssetMetadata = (
  metadata: unknown,
  capturedAt: Date | null,
  assetMetadata?: AssetMetadata
): Prisma.InputJsonObject | undefined => {
  const next = { ...(withCapturedAt(metadata, capturedAt) ?? {}) } as Record<string, unknown>;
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
    private readonly derivatives: DeviceMediaDerivativesService
  ) {}

  private async ensureCapturedAt(photo: {
    id: string;
    path: string;
    groupId: string;
    createdAt: Date;
    capturedAt?: Date | null;
    metadata?: unknown;
  }) {
    const fromMetadata = metadataCapturedAt(photo.metadata);
    if (fromMetadata) {
      if (photo.capturedAt?.getTime() !== fromMetadata.getTime()) {
        await this.saveCapturedAt(photo, fromMetadata, fromMetadata);
      }

      return fromMetadata;
    }

    if (photo.capturedAt) {
      return photo.capturedAt;
    }

    const photoPath = resolveStoredMediaPath(photo.groupId, photo.path);
    const source = fs.existsSync(photoPath) ? fs.readFileSync(photoPath) : null;
    if (!source) {
      return photo.createdAt;
    }

    const extracted = await extractCapturedAt(source);
    const resolved = extracted ?? photo.createdAt;
    await this.saveCapturedAt(photo, resolved, extracted);

    return resolved;
  }

  private async saveCapturedAt(photo: { id: string; metadata?: unknown }, capturedAt: Date, storedAt: Date | null) {
    await this.prisma.media.update({
      where: { id: photo.id },
      data: { capturedAt, metadata: withCapturedAt(photo.metadata, storedAt) },
    });

    await this.albumService.refreshCapturedAtForMedia([photo.id]);
  }

  async repairCapturedAtFromMetadata(groupIds: string[]) {
    if (!groupIds.length) {
      return;
    }

    const updatedPhotos = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "Media"
      SET "capturedAt" = NULLIF("metadata"->>'capturedAt', '')::timestamptz
      WHERE "groupId" IN (${Prisma.join(groupIds)})
        AND NULLIF("metadata"->>'capturedAt', '') IS NOT NULL
        AND "capturedAt" IS DISTINCT FROM NULLIF("metadata"->>'capturedAt', '')::timestamptz
      RETURNING "id"
    `;

    await this.albumService.refreshCapturedAtForMedia(updatedPhotos.map((photo) => photo.id));
  }

  async repairCapturedAtForPhotos(
    photos: Array<{ id: string; createdAt: Date; capturedAt?: Date | null; metadata?: unknown }>
  ) {
    const stalePhotos = photos
      .map((photo) => ({ id: photo.id, capturedAt: photo.capturedAt, resolved: resolveCapturedAt(photo) }))
      .filter((photo) => photo.capturedAt?.getTime() !== photo.resolved.getTime());

    if (!stalePhotos.length) {
      return;
    }

    await Promise.all(
      stalePhotos.map((photo) =>
        this.prisma.media.update({ where: { id: photo.id }, data: { capturedAt: photo.resolved } })
      )
    );

    await this.albumService.refreshCapturedAtForMedia(stalePhotos.map((photo) => photo.id));
  }

  toGalleryImageResponse(media: MediaSummary & { deletedAt?: Date | null }): GalleryImageResponse {
    return {
      id: media.id,
      type: 'photo',
      imagePath: `${API_PREFIX_PATH}/gallery/photo/${media.id}/file`,
      previewPath: `${API_PREFIX_PATH}/gallery/photo/${media.id}/preview`,
      thumbnailPath: media.thumbnailPath ? `${API_PREFIX_PATH}/gallery/photo/${media.id}/thumbnail` : undefined,
      thumbnailPending: Boolean(media.derivativeDueAt && !media.deletedAt),
      groupId: media.group.id,
      groupName: media.group.name,
      displayable: Boolean(media.thumbnailPath) || asStoredMetadata(media.metadata).mediaType === 'video',
      ...getStoredVideoDetails(media.metadata),
      sidecarCount: Math.max(media._count.files - 1, 0),
      capturedAt: resolveCapturedAt(media),
      createdAt: media.createdAt,
    };
  }

  private async getPhotoOrThrow(id: string, user: TokenPayload) {
    const photo = await this.prisma.media.findUnique({
      where: { id },
      select: { ...MEDIA_SUMMARY_SELECT, path: true, groupId: true, hash: true, deletedAt: true },
    });
    if (!photo) {
      throw Err.NotFound('api.photosErrorNotFound');
    }

    await this.groupAccess.assert(user, photo.groupId);

    return photo;
  }

  private async ensurePhotoIds(
    photoIds: string[],
    user: TokenPayload,
    state: Prisma.MediaWhereInput,
    required: GroupAccessRequirement
  ) {
    const ids = uniqueIds(photoIds);
    if (!ids.length) {
      return ids;
    }

    const photos = await this.prisma.media.findMany({
      where: { id: { in: ids }, ...state },
      select: { groupId: true },
    });
    if (photos.length !== ids.length) {
      throw Err.BadRequest('api.photosPhotosMissing');
    }

    const groupIds = new Set(photos.map((photo) => photo.groupId));
    await Promise.all(Array.from(groupIds, (groupId) => this.groupAccess.assert(user, groupId, required)));

    return ids;
  }

  // Trash, restore and permanent delete act on the whole media item, sidecar files included.
  // Without `ids` the action applies to everything currently in the trash.
  private async bulkAction(
    action: BulkAction,
    user: TokenPayload,
    ids?: string[],
    groupIds?: string[]
  ): Promise<MediaBulkActionResponse> {
    const scope = ids ? 'selected' : 'all';
    const state: Prisma.MediaWhereInput = { deletedAt: action === 'trash' ? null : { not: null } };
    const required: GroupAccessRequirement = action === 'delete-permanently' ? GroupAccess.admin : GroupAccess.edit;
    const accessScope = await this.groupAccess.scope(user, required);
    const groupScope: Prisma.MediaWhereInput = groupIds?.length ? { groupId: { in: uniqueIds(groupIds) } } : {};
    const photoIds = ids
      ? await this.ensurePhotoIds(ids, user, state, required)
      : (
          await this.prisma.media.findMany({ where: { AND: [accessScope, groupScope, state] }, select: { id: true } })
        ).map((photo) => photo.id);

    if (!photoIds.length) {
      return { action, photoIds: [], scope, status: 'success', count: 0 };
    }

    // Albums must be read before a permanent delete drops the links.
    const albumIds = await this.albumService.findIdsForMedia(photoIds);
    const where: Prisma.MediaWhereInput = {
      AND: [accessScope, groupScope, state, ...(ids ? [{ id: { in: photoIds } }] : [])],
    };
    let count: number;
    if (action === 'delete-permanently') {
      const purgeTargets = await this.prisma.media.findMany({
        where,
        select: {
          id: true,
          groupId: true,
          files: { select: { path: true } },
        },
      });
      await this.deviceMedia.markPurged(purgeTargets.map((target) => target.id));
      const paths = new Map<string, { groupId: string; storedPath: string }>();
      for (const target of purgeTargets) {
        for (const file of target.files) {
          paths.set(`${target.groupId}\0${file.path}`, { groupId: target.groupId, storedPath: file.path });
        }
      }
      await Promise.all(
        [...paths.values()].map(({ groupId, storedPath }) =>
          fs.promises.rm(resolveStoredMediaPath(groupId, storedPath), { force: true })
        )
      );
      count = (await this.prisma.media.deleteMany({ where: { ...where, id: { in: photoIds } } })).count;
    } else {
      count = (
        await this.prisma.$transaction(async (tx) => {
          await this.deviceMedia.lockReceiptOwners(photoIds, tx);
          const updated = await tx.media.updateMany({
            where,
            data: { deletedAt: action === 'trash' ? new Date() : null },
          });
          if (updated.count > 0) {
            if (action === 'trash') {
              await this.deviceMedia.markTrashed(photoIds, tx);
            } else {
              await this.deviceMedia.markRestored(photoIds, tx);
            }
          }
          return updated;
        })
      ).count;
    }

    if (action === 'restore' && count) this.derivatives.wake();
    await this.albumService.refreshAlbums(albumIds);

    return { action, photoIds, scope, status: 'success', count };
  }

  private createStreamableFile(filePath: string) {
    return new StreamableFile(fs.createReadStream(filePath), { type: getFileMimeType(filePath) });
  }

  private async resolveUploadTarget(groupId: string, originalName: string, capturedAt: Date | null) {
    const stem = getStemKey('', originalName);

    if (!capturedAt) {
      const matchingMedia = await this.prisma.media.findMany({
        where: {
          groupId,
          deletedAt: null,
          path: { startsWith: `${groupId}/_media/` },
          OR: [{ stemKey: stem }, { stemKey: { endsWith: `/${stem}` } }],
        },
        orderBy: { createdAt: 'desc' },
        take: 2,
        select: { path: true, stemKey: true, capturedAt: true },
      });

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

    const groupId = await this.groupAccess.resolveGroupId(user, dto.groupId, GroupAccess.edit);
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
      await this.groupAccess.assert(user, groupId, GroupAccess.edit);
      return this.commitUpload(
        { groupId, originalName, filePath: stagedPath, size: file.size, hash, capturedAt, ownerId: user.sub },
        dto.conflict,
        signal
      );
    });
  }

  private async commitUpload(
    input: Omit<AttachFileInput, 'stemKey' | 'modifiedAt' | 'role'>,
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
    const duplicate = await this.findDuplicate(groupId, hash);
    if (duplicate) return this.toGalleryImageResponse(duplicate.media);

    signal.throwIfAborted();
    await fs.promises.mkdir(target.directory, { recursive: true });
    const filePath = await this.writeUniqueFile(target.directory, originalName, input.filePath);

    let result: AttachFileResult;
    try {
      signal.throwIfAborted();
      const fileStats = await fs.promises.stat(filePath);
      result = await this.attachFile(
        {
          ...input,
          filePath,
          originalName,
          stemKey: target.stemKey,
          capturedAt: target.capturedAt,
          modifiedAt: fileStats.mtime,
        },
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
    const thumbnailOutputPath = getThumbnailOutputPath(asset);
    const previewOutputPath = getPreviewOutputPath(asset);

    if (video) {
      let metadata: VideoAssetMetadata = { mediaType: 'video' };
      let thumbnailPath: string | null = null;

      try {
        metadata = await probeVideo(filePath);
      } catch (error) {
        this.logDerivativeFailure(filePath, 'probe video metadata', error);
      }

      try {
        await prepareMediaDerivatives({
          mediaPath: filePath,
          thumbnailPath: thumbnailOutputPath,
        });
        thumbnailPath = getStoredThumbnailPathForMedia(asset);
      } catch (error) {
        this.logDerivativeFailure(filePath, 'create a thumbnail', error);
      }

      return {
        thumbnailPath,
        capturedAt,
        resolvedCapturedAt: asset.capturedAt,
        metadata,
      };
    }

    try {
      await prepareMediaDerivatives({
        mediaPath: filePath,
        thumbnailPath: thumbnailOutputPath,
        previewPath: previewOutputPath,
      });
    } catch (error) {
      this.logDerivativeFailure(filePath, 'create image derivatives', error);
      return null;
    }

    return {
      thumbnailPath: getStoredThumbnailPathForMedia(asset),
      capturedAt,
      resolvedCapturedAt: asset.capturedAt,
      metadata: { mediaType: 'image' } as const,
    };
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
      available: true,
      displayable: assets !== null,
    };
    return { assets, fileData };
  }

  private findDuplicate(groupId: string, hash: string) {
    return this.prisma.mediaFile.findFirst({
      where: { hash, media: { groupId } },
      select: { id: true, media: { select: MEDIA_SUMMARY_SELECT } },
    });
  }

  // Registers an on-disk file and attaches it to the media item sharing its stem, creating one if needed.
  private async attachFile(input: AttachFileInput, signal?: AbortSignal): Promise<AttachFileResult> {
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
      const fallbackCapturedAt = existing ? resolveCapturedAt(existing) : createdAt;
      const { assets, fileData } = await this.prepareAttachment(input, fallbackCapturedAt);
      signal?.throwIfAborted();
      const promote = assets !== null && !existing?.thumbnailPath && !existing?.derivativeDueAt;
      const role = input.role ?? storedComponentRole(originalName, !existing || promote);

      if (existing) {
        // The main file is the first displayable one; a later displayable file only takes over from a non-displayable main.
        const media = await this.prisma.media.update({
          where: { id: existing.id },
          data: {
            files: { create: { ...fileData, role } },
            ...(promote
              ? {
                  path: fileData.path,
                  hash,
                  thumbnailPath: assets.thumbnailPath,
                  capturedAt: assets.resolvedCapturedAt,
                  metadata: withAssetMetadata(existing.metadata, assets.capturedAt, assets.metadata),
                }
              : {}),
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        return { media, promoted: promote };
      }

      try {
        const media = await this.prisma.media.create({
          data: {
            url: '',
            path: fileData.path,
            hash,
            stemKey,
            thumbnailPath: assets?.thumbnailPath ?? null,
            capturedAt: assets?.resolvedCapturedAt ?? capturedAt ?? createdAt,
            createdAt,
            metadata: withAssetMetadata(null, assets?.capturedAt ?? capturedAt ?? null, assets?.metadata),
            ownerId,
            groupId,
            files: { create: { ...fileData, role } },
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        return { media, promoted: false };
      } catch (error) {
        // A concurrent upload with the same stem created the media first; retry as an attach.
        if (attempt === 0 && (error as { code?: string }).code === 'P2002') {
          continue;
        }

        throw error;
      }
    }
  }

  async prepareDeviceMediaManifest(input: {
    groupId: string;
    capturedAt: Date;
    files: DeviceMediaManifestFileInput[];
  }) {
    const main = input.files.find((component) => component.role === 'main');
    if (!main) {
      throw new Error('Device media manifest must contain a main file.');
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
        null,
        input.capturedAt,
        supported ? { mediaType: video ? 'video' : 'image' } : undefined
      ),
      files: input.files.map((component) => ({
        originalName: component.originalName,
        path: getStoredMediaPath(component.filePath),
        hash: component.hash,
        size: component.size,
        modifiedAt: component.modifiedAt,
        available: true,
        displayable: component === main ? video : isSupportedMedia(component.originalName),
        role: component.role,
      })),
    };
  }

  async indexScannedFile(input: IndexScannedFileInput) {
    if (!input.existingFileId && !input.mediaId) {
      const duplicate = await this.findDuplicate(input.groupId, input.hash);
      if (duplicate) return { duplicate: true, fileId: duplicate.id, mediaId: duplicate.media.id };
      const { media, promoted } = await this.attachFile(input);
      if (promoted) await this.albumService.refreshCapturedAtForMedia([media.id]);
      const file = await this.prisma.mediaFile.findFirstOrThrow({
        where: { mediaId: media.id, path: getStoredMediaPath(input.filePath) },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      return { duplicate: false, fileId: file.id, mediaId: media.id };
    }

    const select = {
      id: true,
      path: true,
      hash: true,
      thumbnailPath: true,
      derivativeDueAt: true,
      createdAt: true,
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
    const { assets, fileData } = await this.prepareAttachment(input, resolveCapturedAt(media));
    const isMain = existing
      ? media.path === existing.path
      : media.hash === input.hash || (!media.thumbnailPath && !media.derivativeDueAt);
    const role = input.role ?? storedComponentRole(input.originalName, isMain);
    const mediaData: Prisma.MediaUpdateInput = isMain
      ? {
          path: fileData.path,
          hash: input.hash,
          stemKey: input.stemKey,
          thumbnailPath: assets?.thumbnailPath ?? null,
          derivativeDueAt: null,
          capturedAt: assets?.resolvedCapturedAt ?? media.capturedAt,
          metadata: withAssetMetadata(media.metadata, assets?.capturedAt ?? null, assets?.metadata),
        }
      : {};
    const [file] = await this.prisma.$transaction([
      input.existingFileId
        ? this.prisma.mediaFile.update({ where: { id: input.existingFileId }, data: { ...fileData, role } })
        : this.prisma.mediaFile.create({ data: { ...fileData, role, mediaId: media.id } }),
      ...(isMain || !existing ? [this.prisma.media.update({ where: { id: media.id }, data: mediaData })] : []),
    ]);

    if (isMain && assets?.capturedAt) {
      await this.albumService.refreshCapturedAtForMedia([media.id]);
    }
    return { duplicate: false, fileId: file.id, mediaId: media.id };
  }

  async finalizeScannedMedia(groupId: string, mediaIds: string[]) {
    if (!mediaIds.length) {
      return;
    }

    const media = await this.prisma.media.findMany({
      where: { groupId, id: { in: [...new Set(mediaIds)] } },
      select: {
        id: true,
        path: true,
        hash: true,
        thumbnailPath: true,
        derivativeDueAt: true,
        capturedAt: true,
        stemKey: true,
        files: {
          where: { available: true },
          orderBy: [{ displayable: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, path: true, hash: true, originalName: true, displayable: true },
        },
      },
    });

    await this.prisma.$transaction(
      media.flatMap((item) => {
        const main = item.files.find((file) => file.path === item.path) ?? item.files[0];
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
          ...item.files.map((file) =>
            this.prisma.mediaFile.update({
              where: { id: file.id },
              data: { role: storedComponentRole(file.originalName, file.path === main.path) },
            })
          ),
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
      })
    );
  }

  async findOne(id: string, user: TokenPayload): Promise<GalleryImageResponse> {
    const photo = await this.getPhotoOrThrow(id, user);
    return this.toGalleryImageResponse({ ...photo, capturedAt: await this.ensureCapturedAt(photo) });
  }

  private async readImageDetails(filePath: string): Promise<Partial<MediaFileInfoResponse>> {
    if (!fs.existsSync(filePath)) {
      return {};
    }

    const details: Partial<MediaFileInfoResponse> = {};

    try {
      const { width, height } = await readImageDimensions(filePath);
      if (width && height) {
        details.width = width;
        details.height = height;
      }
    } catch {
      // Unreadable images just have no dimensions.
    }

    try {
      const exif = await parseExif(filePath, {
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
      });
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
    const media = await this.getPhotoOrThrow(id, user);
    const files = await this.prisma.mediaFile.findMany({
      where: { mediaId: media.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const fileInfos = await Promise.all(
      files.map(async (file): Promise<MediaFileInfoResponse> => {
        const filePath = resolveStoredMediaPath(media.groupId, file.path);

        return {
          id: file.id,
          originalName: file.originalName,
          extension: path.extname(file.originalName).toLowerCase(),
          mimeType: getFileMimeType(file.originalName),
          size: Number(file.size),
          hash: file.hash,
          path: file.path,
          displayable: file.displayable,
          isMain: file.path === media.path,
          createdAt: file.createdAt,
          ...(isSupportedVideo(file.originalName)
            ? getStoredVideoDetails(media.metadata)
            : file.displayable
              ? await this.readImageDetails(filePath)
              : {}),
        };
      })
    );

    return {
      id: media.id,
      groupId: media.groupId,
      groupName: media.group.name,
      capturedAt: resolveCapturedAt(media),
      createdAt: media.createdAt,
      deletedAt: media.deletedAt,
      files: fileInfos.sort((left, right) => Number(right.isMain) - Number(left.isMain)),
    };
  }

  async remove(id: string, user: TokenPayload) {
    const photo = await this.getPhotoOrThrow(id, user);

    if (!photo.deletedAt) {
      await this.trashMany([photo.id], user);
      return this.findOne(photo.id, user);
    }

    return this.removeManyPermanently([photo.id], user);
  }

  trashMany(photoIds: string[], user: TokenPayload) {
    return this.bulkAction('trash', user, photoIds);
  }

  restoreMany(photoIds: string[], user: TokenPayload) {
    return this.bulkAction('restore', user, photoIds);
  }

  restoreAll(user: TokenPayload, groupIds?: string[]) {
    return this.bulkAction('restore', user, undefined, groupIds);
  }

  removeManyPermanently(photoIds: string[], user: TokenPayload) {
    return this.bulkAction('delete-permanently', user, photoIds);
  }

  removeAllTrashed(user: TokenPayload, groupIds?: string[]) {
    return this.bulkAction('delete-permanently', user, undefined, groupIds);
  }

  async findImage(id: string, user: TokenPayload, response: Response, range?: string) {
    const photo = await this.getPhotoOrThrow(id, user);
    const photoPath = resolveStoredMediaPath(photo.groupId, photo.path);
    if (!photo?.path || !fs.existsSync(photoPath)) {
      throw Err.NotFound('api.photosErrorNotFound');
    }

    return createStreamableFile(photoPath, response, range);
  }

  async createViewerToken(id: string, user: TokenPayload) {
    await this.getPhotoOrThrow(id, user);
    return { token: signViewerToken(this.jwtService, user, { kind: 'media', mediaId: id }) };
  }

  async findPreview(id: string, user: TokenPayload) {
    const photo = await this.getPhotoOrThrow(id, user);
    const photoPath = resolveStoredMediaPath(photo.groupId, photo.path);
    if (!photo?.path || !photo.thumbnailPath || !fs.existsSync(photoPath)) {
      throw Err.NotFound('api.photosErrorNotFound');
    }

    const capturedAt = resolveCapturedAt(photo);
    const asset = { groupId: photo.groupId, capturedAt, hash: photo.hash };
    const previewPath = isSupportedImage(photoPath) ? await ensurePreviewAsset(photoPath, asset) : null;
    return this.createStreamableFile(previewPath ?? photoPath);
  }

  async findThumbnail(id: string, user: TokenPayload) {
    const photo = await this.getPhotoOrThrow(id, user);
    const thumbnailPath = photo.thumbnailPath ? resolveStoredThumbnailPath(photo.thumbnailPath) : null;
    if (!thumbnailPath || !fs.existsSync(thumbnailPath)) {
      throw Err.NotFound('api.photosThumbnailErrorNotFound');
    }

    return this.createStreamableFile(thumbnailPath);
  }
}
