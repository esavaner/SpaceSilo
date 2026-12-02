import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import { MediaService } from '@/services/media.service';
import * as fs from 'fs';
import * as path from 'path';
import {
  type FindGalleryImagesRequest,
  type GalleryImagePageResponse,
  type GalleryScanFailureResponse,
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
  hashFile,
  isGalleryImage,
  isIgnoredFile,
  isSupportedImage,
  listFilesRecursive,
} from '@/common/media-assets';
import { compareNewest, uniqueIds } from '@/common/utils';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { resolveStorageGroupPathAsync } from '@/common/group-path';
import { Err } from '@/common/api-message';

const DEFAULT_GALLERY_PAGE_SIZE = 50;
const MAX_GALLERY_PAGE_SIZE = 200;

type ScannedFile = {
  groupId: string;
  ownerId: string;
  filePath: string;
  storedPath: string;
  originalName: string;
  stemKey: string;
  size: number;
  modifiedAt: Date;
  image: boolean;
  sidecar: boolean;
};

const newScanStatus = (mode: GalleryScanResponse['mode'] = 'incremental'): GalleryScanResponse => ({
  status: 'idle',
  phase: 'idle',
  mode,
  progress: 0,
  totalFiles: 0,
  processedFiles: 0,
  filesSeen: 0,
  imageFiles: 0,
  sidecarFiles: 0,
  otherFiles: 0,
  indexedFiles: 0,
  movedFiles: 0,
  skippedFiles: 0,
  failedFiles: 0,
  reservedRoots: [],
  unknownRoots: [],
  failures: [],
  scannedImages: 0,
  addedImages: 0,
  skippedPaths: [],
  failedPaths: [],
});

@Injectable()
export class GalleryService {
  private readonly logger = new Logger(GalleryService.name);
  private scanRunning = false;
  private scanStatus = newScanStatus();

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
        const files = await listFilesRecursive(await resolveStorageGroupPathAsync(group.id));
        let storageSize = 0;
        for (const filePath of files) {
          storageSize += (await fs.promises.lstat(filePath)).size;
        }
        const indexedImages = await this.prisma.media.count({
          where: { groupId: group.id, deletedAt: null, files: { some: { available: true } } },
        });
        return {
          groupId: group.id,
          groupName: group.name,
          totalFiles: files.length,
          totalImages: files.filter(isSupportedImage).length,
          indexedImages,
          storageSize,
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

  getScanStatus(): GalleryScanResponse {
    return {
      ...this.scanStatus,
      reservedRoots: [...this.scanStatus.reservedRoots],
      unknownRoots: [...this.scanStatus.unknownRoots],
      failures: this.scanStatus.failures.map((failure) => ({ ...failure })),
      skippedPaths: [...this.scanStatus.skippedPaths],
      failedPaths: [...this.scanStatus.failedPaths],
    };
  }

  scan(_user: TokenPayload): GalleryScanResponse {
    return this.startScan('incremental');
  }

  resetAndScan(_user: TokenPayload): GalleryScanResponse {
    return this.startScan('reset');
  }

  private startScan(mode: GalleryScanResponse['mode']) {
    if (this.scanRunning) {
      throw Err.Conflict('api.gallery.scanInProgress');
    }

    this.scanRunning = true;
    this.scanStatus = {
      ...newScanStatus(mode),
      status: 'running',
      phase: mode === 'reset' ? 'resetting' : 'discovering',
      startedAt: new Date(),
    };

    setImmediate(() => {
      void this.runScan();
    });

    return this.getScanStatus();
  }

  private updateScanStatus(update: Partial<GalleryScanResponse>) {
    this.scanStatus = { ...this.scanStatus, ...update };
  }

  private updateLegacySummary() {
    const failures = this.scanStatus.failures;
    this.updateScanStatus({
      scannedImages: this.scanStatus.filesSeen,
      addedImages: this.scanStatus.indexedFiles,
      skippedPaths: [...this.scanStatus.reservedRoots, ...this.scanStatus.unknownRoots],
      failedFiles: failures.length,
      failedPaths: failures.map((failure) => failure.path),
    });
  }

  private addFailure(path: string, messageKey = 'api.gallery.scanFileFailed') {
    const failure: GalleryScanFailureResponse = { path, messageKey };
    this.updateScanStatus({ failures: [...this.scanStatus.failures, failure] });
    this.updateLegacySummary();
    this.logger.warn(`Gallery scan failed for ${path}: ${messageKey}`);
  }

  private async discoverFiles(groups: Array<{ id: string; ownerId: string }>) {
    const { storagePath } = getStoragePaths();
    let rootEntries: fs.Dirent[] = [];
    try {
      rootEntries = await fs.promises.readdir(storagePath, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    const groupIds = new Set(groups.map((group) => group.id));
    const reservedRoots: string[] = [];
    const unknownRoots: string[] = [];
    for (const entry of rootEntries) {
      if (groupIds.has(entry.name)) {
        continue;
      }
      if (entry.name === '_backups' || entry.name === 'backups' || entry.name.startsWith('_')) {
        reservedRoots.push(entry.name);
      } else {
        unknownRoots.push(entry.name);
      }
    }
    this.updateScanStatus({ reservedRoots, unknownRoots });
    this.updateLegacySummary();

    const files: ScannedFile[] = [];
    const unreadableGroupIds = new Set<string>();
    const failedPaths = new Set<string>();
    for (const group of groups) {
      let groupPath: string;
      let groupFiles: string[];
      try {
        groupPath = await resolveStorageGroupPathAsync(group.id);
        groupFiles = await listFilesRecursive(groupPath);
      } catch (error) {
        this.addFailure(group.id, 'api.gallery.scanGroupFailed');
        unreadableGroupIds.add(group.id);
        this.logger.warn(`Gallery scan could not read group ${group.id}`, error);
        continue;
      }

      const discovered: Array<Omit<ScannedFile, 'sidecar'>> = [];
      for (const filePath of groupFiles) {
        if (!this.isIndexableFile(filePath)) {
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        try {
          const stats = await fs.promises.lstat(filePath);
          if (!stats.isFile()) {
            continue;
          }

          discovered.push({
            groupId: group.id,
            ownerId: group.ownerId,
            filePath,
            storedPath: getStoredMediaPath(filePath),
            originalName: path.basename(filePath),
            stemKey: getStemKeyForStoredFile(filePath, group.id, groupPath),
            size: stats.size,
            modifiedAt: stats.mtime,
            image: isGalleryImage(filePath),
          });
        } catch (error) {
          const storedPath = getStoredMediaPath(filePath);
          this.addFailure(storedPath);
          failedPaths.add(storedPath);
          this.logger.warn(`Gallery scan could not inspect ${storedPath}`, error);
        }
      }

      const imageStems = new Set(discovered.filter((file) => file.image).map((file) => file.stemKey));
      for (const file of discovered) {
        files.push({
          ...file,
          sidecar: !file.image && imageStems.has(file.stemKey),
        });
      }
    }

    const imageFiles = files.filter((file) => file.image).length;
    const sidecarFiles = files.filter((file) => file.sidecar).length;
    this.updateScanStatus({
      totalFiles: files.length,
      filesSeen: files.length,
      imageFiles,
      sidecarFiles,
      otherFiles: files.length - imageFiles - sidecarFiles,
    });
    this.updateLegacySummary();
    return { files, unreadableGroupIds, failedPaths };
  }

  private async processGroupFiles(groupId: string, files: ScannedFile[], failedPaths: Set<string>) {
    const discoveredPaths = new Set(files.map((file) => file.storedPath));
    const existingFiles = await this.prisma.mediaFile.findMany({
      where: { media: { groupId } },
      select: {
        id: true,
        path: true,
        hash: true,
        size: true,
        modifiedAt: true,
        available: true,
        mediaId: true,
      },
    });
    const existingMedia = await this.prisma.media.findMany({
      where: { groupId },
      select: { id: true, hash: true },
    });
    const filesByPath = new Map(existingFiles.map((file) => [file.path, file]));
    const filesByHash = new Map<string, typeof existingFiles>();
    for (const file of existingFiles) {
      filesByHash.set(file.hash, [...(filesByHash.get(file.hash) ?? []), file]);
    }
    const mediaByHash = new Map(existingMedia.map((media) => [media.hash, media.id]));
    const activeFileIds = new Set<string>();
    const affectedMediaIds = new Set<string>();
    const failedExistingIds = new Set<string>();

    for (const file of files) {
      const existingAtPath = filesByPath.get(file.storedPath);
      try {
        if (
          existingAtPath?.available &&
          existingAtPath.modifiedAt &&
          existingAtPath.size === file.size &&
          existingAtPath.modifiedAt.getTime() === file.modifiedAt.getTime()
        ) {
          activeFileIds.add(existingAtPath.id);
          affectedMediaIds.add(existingAtPath.mediaId);
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        const hash = await hashFile(file.filePath);
        const currentStat = await fs.promises.lstat(file.filePath);
        if (currentStat.size !== file.size || currentStat.mtime.getTime() !== file.modifiedAt.getTime()) {
          throw new Error('File changed while it was being scanned.');
        }

        const hashMatches = filesByHash.get(hash) ?? [];
        const movedFile = hashMatches.find(
          (candidate) => candidate.path !== file.storedPath && !discoveredPaths.has(candidate.path)
        );
        const duplicateFile = hashMatches.find((candidate) => discoveredPaths.has(candidate.path));
        let result: { fileId: string; mediaId: string };

        if (movedFile) {
          const indexed = await this.mediaService.indexScannedFile({
            ...file,
            hash,
            existingFileId: movedFile.id,
          });
          result = 'mediaId' in indexed ? indexed : { fileId: indexed.fileId, mediaId: indexed.media.id };
          this.updateScanStatus({ movedFiles: this.scanStatus.movedFiles + 1 });
        } else if (existingAtPath && existingAtPath.hash === hash) {
          await this.prisma.mediaFile.update({
            where: { id: existingAtPath.id },
            data: {
              size: file.size,
              modifiedAt: file.modifiedAt,
              available: true,
            },
          });
          activeFileIds.add(existingAtPath.id);
          affectedMediaIds.add(existingAtPath.mediaId);
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        } else if (existingAtPath) {
          const indexed = await this.mediaService.indexScannedFile({
            ...file,
            hash,
            existingFileId: existingAtPath.id,
          });
          result = 'mediaId' in indexed ? indexed : { fileId: indexed.fileId, mediaId: indexed.media.id };
          this.updateScanStatus({ indexedFiles: this.scanStatus.indexedFiles + 1 });
        } else if (duplicateFile) {
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        } else {
          const matchingMediaId = mediaByHash.get(hash);
          const indexed = await this.mediaService.indexScannedFile({
            ...file,
            hash,
            ...(matchingMediaId ? { mediaId: matchingMediaId } : {}),
          });
          if ('duplicate' in indexed && indexed.duplicate) {
            this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
            continue;
          }
          result = 'mediaId' in indexed ? indexed : { fileId: indexed.fileId, mediaId: indexed.media.id };
          this.updateScanStatus({
            indexedFiles: this.scanStatus.indexedFiles + 1,
            ...(matchingMediaId ? { movedFiles: this.scanStatus.movedFiles + 1 } : {}),
          });
        }

        activeFileIds.add(result.fileId);
        affectedMediaIds.add(result.mediaId);
        const consumedFile = movedFile ?? existingAtPath;
        if (consumedFile) {
          filesByHash.set(
            consumedFile.hash,
            (filesByHash.get(consumedFile.hash) ?? []).filter((candidate) => candidate.id !== consumedFile.id)
          );
        }
        filesByPath.set(file.storedPath, {
          id: result.fileId,
          path: file.storedPath,
          hash,
          size: file.size,
          modifiedAt: file.modifiedAt,
          available: true,
          mediaId: result.mediaId,
        });
        filesByHash.set(hash, [
          ...(filesByHash.get(hash) ?? []),
          {
            id: result.fileId,
            path: file.storedPath,
            hash,
            size: file.size,
            modifiedAt: file.modifiedAt,
            available: true,
            mediaId: result.mediaId,
          },
        ]);
      } catch (error) {
        if (existingAtPath) {
          failedExistingIds.add(existingAtPath.id);
        }
        this.addFailure(file.storedPath);
        this.logger.warn(`Gallery scan could not index ${file.storedPath}`, error);
      } finally {
        this.updateScanStatus({
          processedFiles: this.scanStatus.processedFiles + 1,
          progress:
            this.scanStatus.totalFiles > 0
              ? Math.min(95, Math.floor((this.scanStatus.processedFiles + 1) * 90 / this.scanStatus.totalFiles))
              : 0,
        });
      }
    }

    const unavailableIds = existingFiles
      .filter(
        (file) =>
          !activeFileIds.has(file.id) &&
          !failedExistingIds.has(file.id) &&
          !failedPaths.has(file.path)
      )
      .map((file) => {
        affectedMediaIds.add(file.mediaId);
        return file.id;
      });
    if (unavailableIds.length) {
      await this.prisma.mediaFile.updateMany({
        where: { id: { in: unavailableIds } },
        data: { available: false },
      });
    }

    await this.mediaService.finalizeScannedMedia(groupId, [...affectedMediaIds]);
  }

  private async runScan() {
    try {
      if (this.scanStatus.mode === 'reset') {
        await this.prisma.$transaction([this.prisma.album.deleteMany(), this.prisma.media.deleteMany()]);
      }

      const groups = await this.prisma.group.findMany({ select: { id: true, ownerId: true } });
      const { files, unreadableGroupIds, failedPaths } = await this.discoverFiles(groups);
      this.updateScanStatus({ phase: 'hashing' });
      for (const group of groups) {
        if (unreadableGroupIds.has(group.id)) {
          continue;
        }
        await this.processGroupFiles(
          group.id,
          files.filter((file) => file.groupId === group.id),
          failedPaths
        );
      }
      this.updateScanStatus({ phase: 'reconciling', progress: 97 });
      this.updateLegacySummary();
      this.updateScanStatus({
        status: 'completed',
        phase: 'completed',
        progress: 100,
        completedAt: new Date(),
      });
    } catch (error) {
      this.logger.error('Gallery scan failed', error instanceof Error ? error.stack : String(error));
      this.updateScanStatus({
        status: 'failed',
        phase: 'failed',
        errorKey: 'api.gallery.scanFailed',
        completedAt: new Date(),
      });
    } finally {
      this.scanRunning = false;
    }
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

    const deletedFilter: Prisma.MediaWhereInput = isTrashView
      ? { deletedAt: { not: null } }
      : { deletedAt: null, files: { some: { available: true } } };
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
