import { Injectable, StreamableFile } from '@nestjs/common';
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
import exifr from 'exifr';
import sharp from 'sharp';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Err } from '@/common/api-message';
import { extractCapturedAt, metadataCapturedAt, resolveCapturedAt, withCapturedAt } from '@/common/captured-at';
import {
  MIME_TYPES,
  createThumbnail,
  ensurePreviewAsset,
  getStoredMediaPath,
  getStoredThumbnailPath,
  getMimeType,
  getNormalizedDimensions,
  getStemKey,
  getUploadDirectory,
  getThumbnailOutputPath,
  isSupportedImage,
  resolveStoredMediaPath,
  resolveStoredThumbnailPath,
} from '@/common/media-assets';
import { uniqueIds } from '@/common/utils';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { resolveStorageGroupPath } from '@/common/group-path';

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
  buffer: Buffer;
  filePath: string;
  originalName: string;
  stemKey: string;
  capturedAt?: Date | null;
};

type AttachFileResult = { duplicate: boolean; media: MediaSummary };

type BulkAction = MediaBulkActionResponse['action'];

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly albumService: AlbumService,
    private readonly groupAccess: GroupAccessService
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
      displayable: Boolean(media.thumbnailPath),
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
    const { count } =
      action === 'delete-permanently'
        ? await this.prisma.media.deleteMany({ where })
        : await this.prisma.media.updateMany({ where, data: { deletedAt: action === 'trash' ? new Date() : null } });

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
    const originalName = path.win32.basename(path.posix.basename(suppliedName));
    if (!file?.buffer || !originalName || originalName === '.' || originalName === '..') {
      throw Err.BadRequest('api.photos.fileRequired');
    }

    const groupId = await this.groupAccess.resolveGroupId(user, dto.groupId, GroupAccess.edit);
    const extractedCapturedAt = await extractCapturedAt(file.buffer);
    const target = await this.resolveUploadTarget(
      groupId,
      originalName,
      dto.capturedAt ? new Date(dto.capturedAt) : extractedCapturedAt
    );
    const uploadDirectory = target.directory;
    fs.mkdirSync(uploadDirectory, { recursive: true });
    const filePath = this.writeUniqueFile(uploadDirectory, originalName, file.buffer);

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
      });
    } catch (error) {
      fs.rmSync(filePath, { force: true });
      throw error;
    }

    if (result.duplicate) {
      fs.rmSync(filePath, { force: true });
      throw Err.Conflict('api.photos.duplicate');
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

  private async prepareDisplayableAssets(filePath: string, buffer: Buffer, capturedAtHint?: Date | null) {
    const thumbnailOutputPath = getThumbnailOutputPath(filePath);

    try {
      await createThumbnail(buffer, thumbnailOutputPath);
      await ensurePreviewAsset(filePath, buffer);
    } catch {
      return null;
    }

    return {
      thumbnailPath: getStoredThumbnailPath(thumbnailOutputPath),
      capturedAt: capturedAtHint ?? (await extractCapturedAt(buffer)),
    };
  }

  // Registers an on-disk file and attaches it to the media item sharing its stem, creating one if needed.
  async attachFile({
    ownerId,
    groupId,
    buffer,
    filePath,
    originalName,
    stemKey,
    capturedAt,
  }: AttachFileInput): Promise<AttachFileResult> {
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const duplicate = await this.prisma.mediaFile.findFirst({
      where: { hash, media: { groupId } },
      select: { media: { select: MEDIA_SUMMARY_SELECT } },
    });
    if (duplicate) {
      return { duplicate: true, media: duplicate.media };
    }

    const assets = isSupportedImage(originalName)
      ? await this.prepareDisplayableAssets(filePath, buffer, capturedAt)
      : null;
    const fileData = {
      originalName,
      path: getStoredMediaPath(filePath),
      hash,
      size: buffer.length,
      displayable: assets !== null,
    };

    for (let attempt = 0; ; attempt += 1) {
      const existing = await this.prisma.media.findUnique({
        where: { groupId_stemKey: { groupId, stemKey } },
        select: { id: true, createdAt: true, metadata: true, thumbnailPath: true },
      });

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
                  capturedAt: assets.capturedAt ?? existing.createdAt,
                  metadata: withCapturedAt(existing.metadata, assets.capturedAt),
                }
              : {}),
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        if (promote) {
          await this.albumService.refreshCapturedAtForMedia([media.id]);
        }

        return { duplicate: false, media };
      }

      const createdAt = new Date();

      try {
        const storedPath = getStoredMediaPath(filePath);
        const media = await this.prisma.media.create({
          data: {
            url: '',
            path: storedPath,
            hash,
            stemKey,
            thumbnailPath: assets?.thumbnailPath ?? null,
            capturedAt: capturedAt ?? assets?.capturedAt ?? createdAt,
            createdAt,
            metadata: withCapturedAt(null, capturedAt ?? assets?.capturedAt ?? null),
            ownerId,
            groupId,
            files: { create: fileData },
          },
          select: MEDIA_SUMMARY_SELECT,
        });

        return { duplicate: false, media };
      } catch (error) {
        // A concurrent upload with the same stem created the media first; retry as an attach.
        if (attempt === 0 && (error as { code?: string }).code === 'P2002') {
          continue;
        }

        throw error;
      }
    }
  }

  async repairIndexedMedia(media: MediaSummary, filePath: string, fileBuffer: Buffer) {
    const storedMediaPath = getStoredMediaPath(filePath);
    if (media.path !== storedMediaPath || !isSupportedImage(filePath)) {
      return;
    }

    const thumbnailPath = getThumbnailOutputPath(filePath);
    const storedThumbnailPath = getStoredThumbnailPath(thumbnailPath);
    await ensurePreviewAsset(filePath, fileBuffer);

    const extracted = await extractCapturedAt(fileBuffer);
    const updateData: Prisma.MediaUpdateInput = {};
    const resolved = extracted ?? resolveCapturedAt(media);

    if (extracted && !metadataCapturedAt(media.metadata)) {
      updateData.metadata = withCapturedAt(media.metadata, extracted);
    }

    if (media.capturedAt.getTime() !== resolved.getTime()) {
      updateData.capturedAt = resolved;
    }

    if (media.thumbnailPath !== storedThumbnailPath || !fs.existsSync(thumbnailPath)) {
      await createThumbnail(fileBuffer, thumbnailPath);
      updateData.thumbnailPath = storedThumbnailPath;
    }

    if (Object.keys(updateData).length > 0) {
      await this.prisma.media.update({ where: { id: media.id }, data: updateData });

      if (updateData.capturedAt) {
        await this.albumService.refreshCapturedAtForMedia([media.id]);
      }
    }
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
      const { width, height } = getNormalizedDimensions(await sharp(filePath).metadata());
      if (width && height) {
        details.width = width;
        details.height = height;
      }
    } catch {
      // Unreadable images just have no dimensions.
    }

    try {
      const exif = await exifr.parse(filePath, [
        'Make',
        'Model',
        'LensModel',
        'ISO',
        'FNumber',
        'ExposureTime',
        'FocalLength',
      ]);
      const camera = [exif?.Make, exif?.Model].filter((part) => typeof part === 'string' && part.trim()).join(' ');
      const numberOrUndefined = (value: unknown) => (typeof value === 'number' ? value : undefined);

      details.camera = camera || undefined;
      details.lens = typeof exif?.LensModel === 'string' ? exif.LensModel : undefined;
      details.iso = numberOrUndefined(exif?.ISO);
      details.aperture = numberOrUndefined(exif?.FNumber);
      details.exposureTime = numberOrUndefined(exif?.ExposureTime);
      details.focalLength = numberOrUndefined(exif?.FocalLength);

      const gps = await exifr.gps(filePath);
      details.latitude = numberOrUndefined(gps?.latitude);
      details.longitude = numberOrUndefined(gps?.longitude);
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
        const extension = path.extname(file.originalName).toLowerCase();
        const filePath = resolveStoredMediaPath(media.groupId, file.path);

        return {
          id: file.id,
          originalName: file.originalName,
          extension,
          mimeType: MIME_TYPES[extension],
          size: file.size,
          hash: file.hash,
          path: file.path,
          displayable: file.displayable,
          isMain: file.path === media.path,
          createdAt: file.createdAt,
          ...(file.displayable ? await this.readImageDetails(filePath) : {}),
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

  async findImage(id: string, user: TokenPayload) {
    const photo = await this.getPhotoOrThrow(id, user);
    const photoPath = resolveStoredMediaPath(photo.groupId, photo.path);
    if (!photo?.path || !fs.existsSync(photoPath)) {
      throw Err.NotFound('api.photos.Err.NotFound');
    }

    return this.createStreamableFile(photoPath);
  }

  async findPreview(id: string, user: TokenPayload) {
    const photo = await this.getPhotoOrThrow(id, user);
    const photoPath = resolveStoredMediaPath(photo.groupId, photo.path);
    if (!photo?.path || !photo.thumbnailPath || !fs.existsSync(photoPath)) {
      throw Err.NotFound('api.photos.Err.NotFound');
    }

    const previewPath = await ensurePreviewAsset(photoPath);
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
