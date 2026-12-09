import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import { API_PREFIX_PATH } from '@repo/shared/common';
import {
  Prisma,
  type UploadMediaRequest,
  type GalleryImageResponse,
  type MediaBulkActionResponse,
  type MediaFileInfoResponse,
  type MediaInfoResponse,
  type TokenPayload,
} from '@repo/shared/server';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Err } from '@/common/api-message';
import {
  extractCapturedAt,
  metadataCapturedAt,
  parseExif,
  resolveCapturedAt,
  withCapturedAt,
} from '@/common/captured-at';
import {
  ensurePreviewAsset,
  getStoredMediaPath,
  getMimeType,
  getPreviewOutputPath,
  getStemKeyForStoredPath,
  getStemKey,
  getStoredThumbnailPathForMedia,
  getUploadDirectory,
  getThumbnailOutputPath,
  type DerivativeAssetPath,
  isSupportedImage,
  isSupportedMedia,
  isSupportedVideo,
  prepareMediaDerivatives,
  probeVideo,
  readImageDimensions,
  resolveStoredMediaPath,
  resolveStoredThumbnailPath,
  type VideoAssetMetadata,
} from '@/common/media-assets';
import { getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import { uniqueIds } from '@/common/utils';
import { createStreamableFile } from '@/common/stream-file';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { resolveStorageGroupPath } from '@/common/group-path';
import { JwtService } from '@nestjs/jwt';
import { signViewerToken } from '@/common/viewer-token';
import { DeviceMediaService } from './device-media.service';

const MEDIA_SUMMARY_SELECT = {
  id: true,
  createdAt: true,
  capturedAt: true,
  metadata: true,
  path: true,
  thumbnailPath: true,
  groupId: true,
  group: { select: { id: true, name: true } },
  _count: { select: { files: true } },
} satisfies Prisma.MediaSelect;

type UploadedImageFile = {
  buffer?: Buffer;
  originalname: string;
};

export type MediaSummary = Prisma.MediaGetPayload<{ select: typeof MEDIA_SUMMARY_SELECT }>;

type AttachFileInput = {
  ownerId: string;
  groupId: string;
  filePath: string;
  originalName: string;
  stemKey: string;
  buffer?: Buffer;
  hash?: string;
  size?: number;
  modifiedAt?: Date;
  capturedAt?: Date | null;
  role?: string;
};

type AttachFileResult = { duplicate: boolean; media: MediaSummary; fileId: string };

export type DeviceMediaManifestFileInput = {
  filePath: string;
  originalName: string;
  hash: string;
  size: number;
  role: string;
  modifiedAt?: Date;
};

export type PreparedDeviceMediaManifest = {
  path: string;
  hash: string;
  stemKey: string;
  thumbnailPath: string | null;
  capturedAt: Date;
  metadata?: Prisma.InputJsonValue;
  files: Array<{
    originalName: string;
    path: string;
    hash: string;
    size: number;
    modifiedAt?: Date;
    available: true;
    displayable: boolean;
    role: string;
  }>;
};

type IndexScannedFileInput = Required<
  Pick<
    AttachFileInput,
    'ownerId' | 'groupId' | 'filePath' | 'originalName' | 'stemKey' | 'hash' | 'size' | 'modifiedAt'
  >
> & {
  existingFileId?: string;
  mediaId?: string;
  role?: string;
};

type BulkAction = MediaBulkActionResponse['action'];

type AssetMetadata = { mediaType: 'image' } | VideoAssetMetadata;

const asStoredMetadata = (metadata: unknown) =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};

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
    private readonly deviceMedia: DeviceMediaService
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

  toGalleryImageResponse(media: {
    id: string;
    createdAt: Date;
    capturedAt: Date;
    metadata?: unknown;
    thumbnailPath?: string | null;
    group: { id: string; name: string };
    _count: { files: number };
  }): GalleryImageResponse {
    return {
      id: media.id,
      type: 'photo',
      imagePath: `${API_PREFIX_PATH}/gallery/photo/${media.id}/file`,
      previewPath: `${API_PREFIX_PATH}/gallery/photo/${media.id}/preview`,
      thumbnailPath: `${API_PREFIX_PATH}/gallery/photo/${media.id}/thumbnail`,
      groupId: media.group.id,
      groupName: media.group.name,
      displayable: Boolean(media.thumbnailPath) || asStoredMetadata(media.metadata).mediaType === 'video',
      ...getStoredVideoDetails(media.metadata),
      sidecarCount: Math.max(media._count.files - 1, 0),
      capturedAt: media.capturedAt,
      createdAt: media.createdAt,
    };
  }

  private findPhoto(id: string) {
    return this.prisma.media.findUnique({
      where: { id },
      include: {
        group: { select: { id: true, name: true } },
        _count: { select: { files: true } },
      },
    });
  }

  private async getPhotoOrThrow(id: string, user: TokenPayload, required: GroupAccessRequirement = GroupAccess.read) {
    const photo = await this.findPhoto(id);
    if (!photo) {
      throw Err.NotFound('api.photos.Err.NotFound');
    }

    await this.groupAccess.assertResource(user, { groupId: photo.groupId }, required);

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
      select: {
        id: true,
        ownerId: true,
        groupId: true,
      },
    });
    if (photos.length !== ids.length) {
      throw Err.BadRequest('api.photos.photosMissing');
    }

    await Promise.all(
      photos.map((photo) => this.groupAccess.assertResource(user, { groupId: photo.groupId }, required))
    );

    return ids;
  }

  private async accessScope(user: TokenPayload, required: GroupAccessRequirement): Promise<Prisma.MediaWhereInput> {
    if (this.groupAccess.hasServerWideAccess(user)) {
      return {};
    }

    const groupIds = (await this.groupAccess.findAccessibleGroupIds(user, required)).map((group) => group.id);
    return { groupId: { in: groupIds } };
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
    const accessScope = await this.accessScope(user, required);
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
    let count = 0;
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

    await this.albumService.refreshAlbums(albumIds);

    return { action, photoIds, scope, status: 'success', count };
  }

  private createStreamableFile(filePath: string) {
    return new StreamableFile(fs.createReadStream(filePath), { type: getMimeType(filePath) });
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

  async create(file: UploadedImageFile, dto: UploadMediaRequest, user: TokenPayload) {
    const suppliedName = file?.originalname ?? '';
    let originalName = path.win32.basename(path.posix.basename(suppliedName));
    if (!file?.buffer || !originalName || originalName === '.' || originalName === '..') {
      throw Err.BadRequest('api.photos.fileRequired');
    }

    const groupId = await this.groupAccess.resolveGroupId(user, dto.groupId, GroupAccess.edit);
    const extractedCapturedAt = isSupportedVideo(originalName) ? null : await extractCapturedAt(file.buffer);
    let target = await this.resolveUploadTarget(
      groupId,
      originalName,
      dto.capturedAt ? new Date(dto.capturedAt) : extractedCapturedAt
    );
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
    const uploadHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const exactDuplicate = collision?.files.some((candidate) => candidate.hash === uploadHash);
    const existingMain = collision?.files.find((candidate) => candidate.displayable);
    const isPairWithExistingImage =
      existingMain && isSupportedVideo(originalName) && !isSupportedVideo(existingMain.originalName);
    if (collision && !exactDuplicate && !isPairWithExistingImage) {
      if (!dto.conflict) {
        throw Err.Conflict('api.photos.uploadCollision');
      }
      if (dto.conflict !== 'rename') {
        throw Err.Conflict('api.photos.uploadCannotReplace');
      }
      const parsed = path.parse(originalName);
      const relativeDirectory = path.relative(resolveStorageGroupPath(groupId), target.directory);
      for (let index = 1; ; index += 1) {
        const candidateName = `${parsed.name} (${index})${parsed.ext}`;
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
    const uploadDirectory = target.directory;
    fs.mkdirSync(uploadDirectory, { recursive: true });
    const filePath = this.writeUniqueFile(uploadDirectory, originalName, file.buffer);
    const fileStats = await fs.promises.stat(filePath);

    let result: AttachFileResult;
    try {
      result = await this.attachFile({
        ownerId: user.sub,
        groupId,
        buffer: file.buffer,
        filePath,
        originalName,
        stemKey: target.stemKey,
        capturedAt: target.capturedAt,
        modifiedAt: fileStats.mtime,
      });
    } catch (error) {
      fs.rmSync(filePath, { force: true });
      throw error;
    }

    if (result.duplicate) {
      fs.rmSync(filePath, { force: true });
      return this.toGalleryImageResponse({ ...result.media, capturedAt: resolveCapturedAt(result.media) });
    }

    return this.toGalleryImageResponse({ ...result.media, capturedAt: resolveCapturedAt(result.media) });
  }

  private writeUniqueFile(dirPath: string, fileName: string, buffer: Buffer) {
    const { name, ext } = path.parse(fileName);

    for (let index = 0; ; index += 1) {
      const candidate = path.join(dirPath, index === 0 ? fileName : `${name} (${index})${ext}`);

      try {
        fs.writeFileSync(candidate, buffer, { flag: 'wx' });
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
    source: Buffer | string,
    input: Omit<DerivativeAssetPath, 'capturedAt'> & {
      capturedAtHint?: Date | null;
      fallbackCapturedAt: Date;
    }
  ) {
    const video = isSupportedVideo(filePath);
    const capturedAt = input.capturedAtHint ?? (video ? null : await extractCapturedAt(source));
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
        source,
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
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    this.logger.warn(`Could not ${operation} for ${path.basename(filePath)}${code ? ` (${code})` : ''}.`);
  }

  // Registers an on-disk file and attaches it to the media item sharing its stem, creating one if needed.
  async attachFile(input: AttachFileInput): Promise<AttachFileResult> {
    const { ownerId, groupId, buffer, filePath, originalName, stemKey, capturedAt, modifiedAt } = input;
    const hash = input.hash ?? (buffer ? crypto.createHash('sha256').update(buffer).digest('hex') : null);
    const size = input.size ?? buffer?.length;
    if (!hash || size === undefined) {
      throw new Error('Media attachment requires file content or precomputed hash and size.');
    }
    const source = buffer ?? filePath;
    const duplicate = await this.prisma.mediaFile.findFirst({
      where: { hash, media: { groupId } },
      select: { id: true, media: { select: MEDIA_SUMMARY_SELECT } },
    });
    if (duplicate) {
      return { duplicate: true, media: duplicate.media, fileId: duplicate.id };
    }

    for (let attempt = 0; ; attempt += 1) {
      const existing = await this.prisma.media.findUnique({
        where: { groupId_stemKey: { groupId, stemKey } },
        select: { id: true, createdAt: true, capturedAt: true, metadata: true, thumbnailPath: true },
      });
      const createdAt = existing?.createdAt ?? new Date();
      const fallbackCapturedAt = existing ? resolveCapturedAt(existing) : createdAt;
      const assets = isSupportedMedia(originalName)
        ? await this.prepareDisplayableAssets(filePath, source, {
            groupId,
            hash,
            capturedAtHint: capturedAt,
            fallbackCapturedAt,
          })
        : null;
      const fileData = {
        originalName,
        path: getStoredMediaPath(filePath),
        hash,
        size,
        modifiedAt,
        available: true,
        displayable: assets !== null,
        role:
          input.role ?? storedComponentRole(originalName, !existing || (assets !== null && !existing.thumbnailPath)),
      };

      if (existing) {
        // The main file is the first displayable one; a later displayable file only takes over from a non-displayable main.
        const promote = assets !== null && !existing.thumbnailPath;
        const media = await this.prisma.media.update({
          where: { id: existing.id },
          data: {
            files: { create: fileData },
            ...(promote
              ? {
                  path: getStoredMediaPath(filePath),
                  hash,
                  thumbnailPath: assets.thumbnailPath,
                  capturedAt: assets.resolvedCapturedAt,
                  metadata: withAssetMetadata(existing.metadata, assets.capturedAt, assets.metadata),
                }
              : {}),
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        if (promote) {
          await this.albumService.refreshCapturedAtForMedia([media.id]);
        }

        const file = await this.prisma.mediaFile.findFirstOrThrow({
          where: { mediaId: media.id, path: fileData.path },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        return { duplicate: false, media, fileId: file.id };
      }

      try {
        const storedPath = getStoredMediaPath(filePath);
        const media = await this.prisma.media.create({
          data: {
            url: '',
            path: storedPath,
            hash,
            stemKey,
            thumbnailPath: assets?.thumbnailPath ?? null,
            capturedAt: assets?.resolvedCapturedAt ?? capturedAt ?? createdAt,
            createdAt,
            metadata: withAssetMetadata(null, assets?.capturedAt ?? capturedAt ?? null, assets?.metadata),
            ownerId,
            groupId,
            files: { create: fileData },
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        const file = await this.prisma.mediaFile.findFirstOrThrow({
          where: { mediaId: media.id, path: fileData.path },
          select: { id: true },
        });
        return { duplicate: false, media, fileId: file.id };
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
  }): Promise<PreparedDeviceMediaManifest> {
    const prepared = [];
    for (const component of input.files) {
      const assets = isSupportedMedia(component.originalName)
        ? await this.prepareDisplayableAssets(component.filePath, component.filePath, {
            groupId: input.groupId,
            hash: component.hash,
            capturedAtHint: component.role === 'main' ? input.capturedAt : undefined,
            fallbackCapturedAt: input.capturedAt,
          })
        : null;
      prepared.push({
        ...component,
        storedPath: getStoredMediaPath(component.filePath),
        assets,
      });
    }

    const main =
      prepared.find((component) => component.role === 'main' && component.assets?.thumbnailPath) ??
      prepared.find((component) => component.role === 'main') ??
      prepared.find((component) => component.assets !== null) ??
      prepared[0];
    if (!main) {
      throw new Error('Device media manifest must contain a file.');
    }
    const capturedAt = main.assets?.resolvedCapturedAt ?? input.capturedAt;
    return {
      path: main.storedPath,
      hash: main.hash,
      stemKey: getStemKeyForStoredPath(main.storedPath, input.groupId),
      thumbnailPath: main.assets?.thumbnailPath ?? null,
      capturedAt,
      metadata: withAssetMetadata(null, main.assets?.capturedAt ?? input.capturedAt, main.assets?.metadata),
      files: prepared.map((component) => ({
        originalName: component.originalName,
        path: component.storedPath,
        hash: component.hash,
        size: component.size,
        modifiedAt: component.modifiedAt,
        available: true,
        displayable: component.assets !== null,
        role: component.role,
      })),
    };
  }

  async indexScannedFile(input: IndexScannedFileInput) {
    const storedPath = getStoredMediaPath(input.filePath);
    const prepareFile = async (fallbackCapturedAt: Date) => {
      const assets = isSupportedMedia(input.originalName)
        ? await this.prepareDisplayableAssets(input.filePath, input.filePath, {
            groupId: input.groupId,
            hash: input.hash,
            fallbackCapturedAt,
          })
        : null;
      return {
        assets,
        fileData: {
          originalName: input.originalName,
          path: storedPath,
          hash: input.hash,
          size: input.size,
          modifiedAt: input.modifiedAt,
          available: true,
          displayable: assets !== null,
        },
      };
    };

    if (input.existingFileId) {
      const existing = await this.prisma.mediaFile.findUniqueOrThrow({
        where: { id: input.existingFileId },
        select: {
          path: true,
          media: {
            select: {
              id: true,
              path: true,
              metadata: true,
              createdAt: true,
              capturedAt: true,
            },
          },
        },
      });
      const { assets, fileData } = await prepareFile(resolveCapturedAt(existing.media));
      const isMain = existing.media.path === existing.path;
      const mediaData: Prisma.MediaUpdateInput = isMain
        ? {
            path: storedPath,
            hash: input.hash,
            stemKey: input.stemKey,
            thumbnailPath: assets?.thumbnailPath ?? null,
            capturedAt: assets?.resolvedCapturedAt ?? existing.media.capturedAt,
            metadata: withAssetMetadata(existing.media.metadata, assets?.capturedAt ?? null, assets?.metadata),
          }
        : {};
      const [file, media] = await this.prisma.$transaction([
        this.prisma.mediaFile.update({
          where: { id: input.existingFileId },
          data: { ...fileData, role: input.role ?? storedComponentRole(input.originalName, isMain) },
        }),
        ...(isMain
          ? [this.prisma.media.update({ where: { id: existing.media.id }, data: mediaData })]
          : [this.prisma.media.findUniqueOrThrow({ where: { id: existing.media.id } })]),
      ]);

      if (isMain && assets?.capturedAt) {
        await this.albumService.refreshCapturedAtForMedia([existing.media.id]);
      }

      return { fileId: file.id, mediaId: media.id };
    }

    if (input.mediaId) {
      const target = await this.prisma.media.findUniqueOrThrow({
        where: { id: input.mediaId },
        select: {
          id: true,
          hash: true,
          thumbnailPath: true,
          createdAt: true,
          capturedAt: true,
          metadata: true,
        },
      });
      const { assets, fileData } = await prepareFile(resolveCapturedAt(target));
      const promote = target.hash === input.hash || !target.thumbnailPath;
      const [file, media] = await this.prisma.$transaction([
        this.prisma.mediaFile.create({
          data: {
            ...fileData,
            role: input.role ?? storedComponentRole(input.originalName, promote),
            mediaId: target.id,
          },
        }),
        this.prisma.media.update({
          where: { id: target.id },
          data: promote
            ? {
                path: storedPath,
                hash: input.hash,
                stemKey: input.stemKey,
                thumbnailPath: assets?.thumbnailPath ?? null,
                capturedAt: assets?.resolvedCapturedAt ?? target.capturedAt,
                metadata: withAssetMetadata(target.metadata, assets?.capturedAt ?? null, assets?.metadata),
              }
            : {},
        }),
      ]);

      if (promote && assets?.capturedAt) {
        await this.albumService.refreshCapturedAtForMedia([target.id]);
      }

      return { fileId: file.id, mediaId: media.id };
    }

    return this.attachFile(input);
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
              data: { thumbnailPath: null },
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
              thumbnailPath: main.displayable ? thumbnailPath : null,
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
      const numberOrUndefined = (value: unknown) => (typeof value === 'number' ? value : undefined);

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
          size: file.size,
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

  // update(id: number, updatePhotoDto: UpdatePhotoDto) {
  //   return `This action updates a #${id} photo`;
  // }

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
      throw Err.NotFound('api.photos.Err.NotFound');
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
      throw Err.NotFound('api.photos.Err.NotFound');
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
      throw Err.NotFound('api.photos.thumbnailErr.NotFound');
    }

    return this.createStreamableFile(thumbnailPath);
  }
}
