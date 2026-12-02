import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import { MediaService } from '@/services/media.service';
import * as fs from 'fs';
import * as path from 'path';
import {
  type FindGalleryImagesRequest,
  type GalleryImagePageResponse,
  type GalleryScanResponse,
  type GalleryStatsResponse,
  type GalleryViewMode,
  type Prisma,
  type TokenPayload,
} from '@repo/shared/server';
import { resolveCapturedAt } from '@/common/captured-at';
import {
  getStoredMediaPath,
  getStemKeyForStoredFile,
  getStoragePaths,
  isIgnoredFile,
  isSupportedImage,
  listFilesRecursive,
} from '@/common/media-assets';
import { compareNewest, uniqueIds } from '@/common/utils';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { resolveStorageGroupPath } from '@/common/group-path';

const DEFAULT_GALLERY_PAGE_SIZE = 50;
const MAX_GALLERY_PAGE_SIZE = 200;
@Injectable()
export class GalleryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mediaService: MediaService,
    private readonly albumService: AlbumService,
    private readonly groupAccess: GroupAccessService
  ) {}

  private async accessScope(
    user: TokenPayload,
    required: GroupAccessRequirement
  ): Promise<{ media: Prisma.MediaWhereInput; album: Prisma.AlbumWhereInput }> {
    if (this.groupAccess.hasServerWideAccess(user)) {
      return { media: {}, album: {} };
    }

    const groupIds = (await this.groupAccess.findAccessibleGroupIds(user, required)).map((group) => group.id);
    return {
      media: { groupId: { in: groupIds } },
      album: { groupId: { in: groupIds } },
    };
  }

  private async accessibleGroups(user: TokenPayload, required: GroupAccessRequirement) {
    const groupIds = (await this.groupAccess.findAccessibleGroupIds(user, required)).map((group) => group.id);
    return this.prisma.group.findMany({
      where: groupIds.length
        ? { id: { in: groupIds } }
        : this.groupAccess.hasServerWideAccess(user)
          ? {}
          : { id: { in: [] } },
      select: { id: true, name: true, ownerId: true },
      orderBy: { name: 'asc' },
    });
  }

  private resolvePageSize(take?: number) {
    return Math.min(Math.max(take ?? DEFAULT_GALLERY_PAGE_SIZE, 1), MAX_GALLERY_PAGE_SIZE);
  }

  private resolveGalleryViewMode(query: FindGalleryImagesRequest): GalleryViewMode {
    return query.viewMode ?? (query.condensed ? 'photos-and-albums' : 'photos-only');
  }

  async getStats(user: TokenPayload): Promise<GalleryStatsResponse> {
    const groups = await this.accessibleGroups(user, GroupAccess.read);
    const stats = await Promise.all(
      groups.map(async (group) => {
        const files = listFilesRecursive(resolveStorageGroupPath(group.id));
        const indexedImages = await this.prisma.media.count({ where: { groupId: group.id } });
        return {
          groupId: group.id,
          groupName: group.name,
          totalFiles: files.length,
          totalImages: files.filter(isSupportedImage).length,
          indexedImages,
          storageSize: files.reduce((total, filePath) => total + fs.statSync(filePath).size, 0),
        };
      })
    );

    return {
      totalFiles: stats.reduce((total, group) => total + group.totalFiles, 0),
      totalImages: stats.reduce((total, group) => total + group.totalImages, 0),
      indexedImages: stats.reduce((total, group) => total + group.indexedImages, 0),
      storageSize: stats.reduce((total, group) => total + group.storageSize, 0),
      groups: stats,
    };
  }

  private isIndexableFile(filePath: string) {
    return !isIgnoredFile(filePath);
  }

  async scan(_user: TokenPayload): Promise<GalleryScanResponse> {
    const { storagePath } = getStoragePaths();
    const groups = await this.prisma.group.findMany({
      select: { id: true, ownerId: true },
    });
    const groupIds = new Set(groups.map((group) => group.id));
    const skippedPaths: string[] = [];
    const failedPaths: string[] = [];
    const files: { groupId: string; ownerId: string; filePath: string }[] = [];

    if (fs.existsSync(storagePath)) {
      for (const entry of fs.readdirSync(storagePath, { withFileTypes: true })) {
        if (groupIds.has(entry.name)) {
          continue;
        }

        skippedPaths.push(entry.name);
      }
    }

    for (const group of groups) {
      try {
        const groupPath = resolveStorageGroupPath(group.id);
        files.push(
          ...listFilesRecursive(groupPath)
            .filter((filePath) => this.isIndexableFile(filePath))
            .map((filePath) => ({ groupId: group.id, ownerId: group.ownerId, filePath }))
        );
      } catch {
        failedPaths.push(group.id);
      }
    }

    let addedFiles = 0;

    for (const { groupId, ownerId, filePath } of files) {
      try {
        const fileBuffer = fs.readFileSync(filePath);
        const result = await this.mediaService.attachFile({
          ownerId,
          groupId,
          buffer: fileBuffer,
          filePath,
          originalName: path.basename(filePath),
          stemKey: getStemKeyForStoredFile(filePath, groupId),
        });

        if (result.duplicate) {
          await this.mediaService.repairIndexedMedia(result.media, filePath, fileBuffer);
        } else {
          addedFiles += 1;
        }
      } catch {
        failedPaths.push(getStoredMediaPath(filePath));
      }
    }

    return {
      scannedImages: files.length,
      addedImages: addedFiles,
      skippedPaths,
      failedPaths,
    };
  }

  async resetAndScan(user: TokenPayload): Promise<GalleryScanResponse> {
    await this.prisma.$transaction([this.prisma.album.deleteMany(), this.prisma.media.deleteMany()]);
    return this.scan(user);
  }

  async findAll(query: FindGalleryImagesRequest, user: TokenPayload): Promise<GalleryImagePageResponse> {
    const skip = Math.max(query.skip ?? 0, 0);
    const take = this.resolvePageSize(query.take);
    const fetchLimit = skip + take + 1;
    const isTrashView = query.trash === true;
    const viewMode = isTrashView ? 'photos-only' : this.resolveGalleryViewMode(query);
    const excludedGroupIds = uniqueIds(query.excludedGroupIds);
    const groupIds = uniqueIds(query.groupIds);

    if (skip === 0) {
      const readableGroups = await this.accessibleGroups(user, GroupAccess.read);
      await this.mediaService.repairCapturedAtFromMetadata(
        readableGroups.map((group) => group.id).filter((groupId) => !groupIds.length || groupIds.includes(groupId))
      );
    }

    if (query.parentAlbumId && !isTrashView) {
      await this.albumService.findOne(query.parentAlbumId, user);
    }

    const descendantAlbumIds =
      query.parentAlbumId && !isTrashView ? await this.albumService.findDescendantIds(query.parentAlbumId, user) : [];
    const currentAlbumTreeIds = query.parentAlbumId && !isTrashView ? [query.parentAlbumId, ...descendantAlbumIds] : [];

    const deletedFilter: Prisma.MediaWhereInput = isTrashView ? { deletedAt: { not: null } } : { deletedAt: null };
    const groupFilter: Prisma.MediaWhereInput =
      groupIds.length || excludedGroupIds.length
        ? {
            groupId: {
              ...(groupIds.length ? { in: groupIds } : {}),
              ...(excludedGroupIds.length ? { notIn: excludedGroupIds } : {}),
            },
          }
        : {};
    const shouldFetchAlbums = !isTrashView && (viewMode === 'photos-and-albums' || viewMode === 'albums-only');

    let albumScope: Prisma.MediaWhereInput | null;

    switch (viewMode) {
      case 'photos-only':
        albumScope = query.parentAlbumId ? { albums: { some: { id: { in: currentAlbumTreeIds } } } } : {};
        break;
      case 'photos-and-albums':
        albumScope = query.parentAlbumId
          ? {
              AND: [
                { albums: { some: { id: query.parentAlbumId } } },
                ...(descendantAlbumIds.length > 0 ? [{ albums: { none: { id: { in: descendantAlbumIds } } } }] : []),
              ],
            }
          : { albums: { none: {} } };
        break;
      case 'photos-not-in-albums-only':
        albumScope = query.parentAlbumId ? { id: { in: [] } } : { albums: { none: {} } };
        break;
      case 'albums-only':
        albumScope = null;
        break;
    }

    const accessScope = await this.accessScope(user, GroupAccess.read);
    const photoWhere =
      albumScope &&
      ({ AND: [accessScope.media, deletedFilter, groupFilter, albumScope] } satisfies Prisma.MediaWhereInput);

    const [photos, albums] = await Promise.all([
      photoWhere
        ? this.prisma.media.findMany({
            where: photoWhere,
            orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
            take: fetchLimit,
            select: {
              id: true,
              createdAt: true,
              capturedAt: true,
              metadata: true,
              thumbnailPath: true,
              groupId: true,
              group: { select: { id: true, name: true } },
              _count: { select: { files: true } },
            },
          })
        : Promise.resolve([]),
      shouldFetchAlbums
        ? this.albumService.findGalleryAlbums({
            user,
            parentId: query.parentAlbumId ?? null,
            take: fetchLimit,
            groupIds,
            excludedGroupIds,
          })
        : Promise.resolve([]),
    ]);

    await this.mediaService.repairCapturedAtForPhotos(photos);

    const photoItems = photos.map((photo) =>
      this.mediaService.toGalleryImageResponse({ ...photo, capturedAt: resolveCapturedAt(photo) })
    );

    const albumItems = albums.map((album) => this.albumService.toGalleryItemResponse(album));
    const pagedItems = photoItems
      .concat(albumItems)
      .sort(compareNewest)
      .slice(skip, skip + take + 1);
    const hasMore = pagedItems.length > take;
    const items = pagedItems.slice(0, take);

    return {
      items,
      hasMore,
      nextSkip: hasMore ? skip + items.length : undefined,
    };
  }
}
