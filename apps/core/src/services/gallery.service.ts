import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import { MEDIA_SUMMARY_SELECT, MediaService } from '@/services/media.service';
import * as fs from 'fs';
import * as path from 'path';
import {
  compareGalleryItems,
  uniqueIds,
  type FindGalleryImagesRequest,
  type GalleryImagePageResponse,
  type GalleryTimelineGroup,
  type GalleryScanRequest,
  type GalleryScanResponse,
  type GalleryStatsResponse,
  Prisma,
  type ApiMessageKey,
  type TokenPayload,
} from '@repo/shared/server';
import {
  getMediaFileStem,
  getStoredMediaPath,
  getStoredThumbnailPathForMedia,
  getStemKeyForStoredFile,
  getStemKeyForStoredPath,
  getStoragePaths,
  getUploadDirectory,
  hashFile,
  mediaContentVersion,
  mediaFileVersion,
  isIgnoredFile,
  isSupportedMedia,
  listFilesRecursive,
  resolveStoredMediaPath,
} from '@/common/media-assets';
import { formatErrorCode } from '@/common/utils';
import { GroupAccess, GroupAccessService } from './group-access.service';
import { resolveStorageGroupPathAsync } from '@/common/group-path';
import { galleryCursor, galleryPageQuery, type GalleryRow } from '@/common/gallery-page';
import { Err } from '@/common/api-message';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaService } from './device-media.service';
import { NotificationsService } from './notifications.service';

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
  fileVersion: string;
  image: boolean;
};

type OrganizationFile = {
  id: string;
  originalName: string;
  path: string;
  hash: string;
  size: bigint;
  displayable: boolean;
};

type OrganizationMedia = {
  id: string;
  path: string;
  thumbnailPath: string | null;
  derivativeDueAt: Date | null;
  capturedAt: Date;
  createdAt: Date;
  files: OrganizationFile[];
};

type OrganizationMove = {
  file: OrganizationFile;
  sourcePath: string;
  targetPath: string;
  targetStoredPath: string;
  targetName: string;
};

type OrganizationPlan = {
  collisionRenamed: boolean;
  moves: OrganizationMove[];
  mainMove: OrganizationMove;
  stemKey: string;
  alreadyOrganized: boolean;
};

const newScanStatus = (mode: GalleryScanResponse['mode'] = 'index', reset = false): GalleryScanResponse => ({
  status: 'idle',
  phase: 'idle',
  mode,
  reset,
  progress: 0,
  totalFiles: 0,
  processedFiles: 0,
  filesSeen: 0,
  imageFiles: 0,
  sidecarFiles: 0,
  otherFiles: 0,
  indexedFiles: 0,
  movedFiles: 0,
  movedItems: 0,
  collisionRenamedItems: 0,
  skippedFiles: 0,
  skippedItems: 0,
  failedFiles: 0,
  failedItems: 0,
  reservedRoots: [],
  unknownRoots: [],
  failures: [],
});

@Injectable()
export class GalleryService {
  private readonly logger = new Logger(GalleryService.name);
  private scanStatus = newScanStatus();

  constructor(
    private readonly prisma: PrismaService,
    private readonly mediaService: MediaService,
    private readonly albumService: AlbumService,
    private readonly groupAccess: GroupAccessService,
    private readonly assets: MediaDerivativesService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly notifications: NotificationsService
  ) {}

  private async accessibleGroups(user: TokenPayload) {
    return this.prisma.group.findMany({
      where: this.groupAccess.accessibleGroupFilter(user),
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  private resolvePageSize(take?: number) {
    return Math.min(Math.max(take ?? DEFAULT_GALLERY_PAGE_SIZE, 1), MAX_GALLERY_PAGE_SIZE);
  }

  async getStats(user: TokenPayload): Promise<GalleryStatsResponse> {
    const groups = await this.accessibleGroups(user);
    const ids = groups.map((group) => group.id);
    // Aggregate the index in one pass. Each available sidecar belongs to the same bucket as its parent.
    const rows = ids.length
      ? await this.prisma.$queryRaw<
          {
            groupId: string;
            totalFiles: number;
            totalImages: number;
            indexedImages: number;
            storageSize: number;
            trashCount: number;
            trashBytes: number;
          }[]
        >`
      SELECT m."groupId",
        count(*) FILTER (WHERE m."deletedAt" IS NULL)::int AS "totalFiles",
        count(*) FILTER (WHERE m."deletedAt" IS NULL AND f.displayable)::int AS "totalImages",
        count(DISTINCT m.id) FILTER (WHERE m."deletedAt" IS NULL)::int AS "indexedImages",
        coalesce(sum(f.size) FILTER (WHERE m."deletedAt" IS NULL), 0)::float8 AS "storageSize",
        count(*) FILTER (WHERE m."deletedAt" IS NOT NULL)::int AS "trashCount",
        coalesce(sum(f.size) FILTER (WHERE m."deletedAt" IS NOT NULL), 0)::float8 AS "trashBytes"
      FROM "Media" m JOIN "MediaFile" f ON f."mediaId" = m.id
      WHERE f.available AND m."groupId" IN (${Prisma.join(ids)})
      GROUP BY m."groupId"`
      : [];
    const byGroup = new Map(rows.map((row) => [row.groupId, row]));
    const stats = groups.map(({ id, name }) => {
      const row = byGroup.get(id);
      return {
        groupId: id,
        groupName: name,
        totalFiles: row?.totalFiles ?? 0,
        totalImages: row?.totalImages ?? 0,
        indexedImages: row?.indexedImages ?? 0,
        storageSize: row?.storageSize ?? 0,
        trash: { count: row?.trashCount ?? 0, bytes: row?.trashBytes ?? 0 },
      };
    });

    return {
      totalFiles: stats.reduce((total, group) => total + group.totalFiles, 0),
      totalImages: stats.reduce((total, group) => total + group.totalImages, 0),
      indexedImages: stats.reduce((total, group) => total + group.indexedImages, 0),
      storageSize: stats.reduce((total, group) => total + group.storageSize, 0),
      trash: {
        count: stats.reduce((total, group) => total + group.trash.count, 0),
        bytes: stats.reduce((total, group) => total + group.trash.bytes, 0),
      },
      derivatives: user.role === 'owner' ? await this.assets.storage() : undefined,
      groups: stats,
    };
  }

  getScanStatus(): GalleryScanResponse {
    return structuredClone(this.scanStatus);
  }

  scan(userId: string, dto: GalleryScanRequest = {}): GalleryScanResponse {
    if (this.scanStatus.status === 'running') {
      throw Err.Conflict('api.galleryScanInProgress');
    }

    const mode = dto.mode ?? 'index';
    const reset = dto.reset ?? false;
    this.scanStatus = {
      ...newScanStatus(mode, reset),
      status: 'running',
      phase: reset ? 'resetting' : 'discovering',
      startedAt: new Date(),
    };

    setImmediate(() => {
      void this.runScan(userId);
    });

    return this.getScanStatus();
  }

  private updateScanStatus(update: Partial<GalleryScanResponse>) {
    this.scanStatus = { ...this.scanStatus, ...update };
  }

  private addFailure(path: string, messageKey: ApiMessageKey = 'api.galleryScanFileFailed') {
    this.scanStatus.failures.push({ path, messageKey });
    this.scanStatus.failedFiles = this.scanStatus.failures.length;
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
      if (entry.name.startsWith('_')) {
        reservedRoots.push(entry.name);
      } else {
        unknownRoots.push(entry.name);
      }
    }
    this.updateScanStatus({ reservedRoots, unknownRoots });

    const filesByGroup = new Map<string, ScannedFile[]>();
    let totalFiles = 0;
    let imageFiles = 0;
    let sidecarFiles = 0;
    const failedPaths = new Set<string>();
    for (const group of groups) {
      let groupPath: string;
      let groupFiles: string[];
      try {
        groupPath = await resolveStorageGroupPathAsync(group.id);
        groupFiles = await listFilesRecursive(groupPath);
      } catch (error) {
        this.addFailure(group.id, 'api.galleryScanGroupFailed');
        this.logger.warn(`Gallery scan could not read group ${group.id}`, error);
        continue;
      }

      const discovered: ScannedFile[] = [];
      for (const filePath of groupFiles) {
        if (isIgnoredFile(filePath)) {
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        try {
          const stats = await fs.promises.lstat(filePath, { bigint: true });
          if (!stats.isFile()) {
            continue;
          }

          discovered.push({
            groupId: group.id,
            ownerId: group.ownerId,
            filePath,
            storedPath: getStoredMediaPath(filePath),
            originalName: path.basename(filePath),
            stemKey: getStemKeyForStoredFile(filePath, groupPath),
            size: Number(stats.size),
            modifiedAt: stats.mtime,
            fileVersion: mediaFileVersion(stats),
            image: isSupportedMedia(filePath),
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
        if (file.image) imageFiles++;
        else if (imageStems.has(file.stemKey)) sidecarFiles++;
      }
      totalFiles += discovered.length;
      filesByGroup.set(group.id, discovered);
    }

    this.updateScanStatus({
      totalFiles,
      filesSeen: totalFiles,
      imageFiles,
      sidecarFiles,
      otherFiles: totalFiles - imageFiles - sidecarFiles,
    });
    return { filesByGroup, failedPaths };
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
        fileVersion: true,
        available: true,
        displayable: true,
        mediaId: true,
      },
    });
    const existingMedia = await this.prisma.media.findMany({
      where: { groupId },
      select: { id: true, hash: true, path: true, thumbnailPath: true, derivativeDueAt: true },
    });
    const filesByPath = new Map(existingFiles.map((file) => [file.path, file]));
    const filesByHash = Map.groupBy(existingFiles, (file) => file.hash);
    const mediaByHash = new Map(existingMedia.map((media) => [media.hash, media.id]));
    const mediaById = new Map(existingMedia.map((media) => [media.id, media]));
    const activeFileIds = new Set<string>();
    const affectedMediaIds = new Set<string>();
    const failedExistingIds = new Set<string>();

    for (const file of files) {
      const existingAtPath = filesByPath.get(file.storedPath);
      const existingMain = existingAtPath ? mediaById.get(existingAtPath.mediaId) : undefined;
      const needsDerivativeIndexing = Boolean(
        existingAtPath &&
        file.image &&
        !(existingMain?.path === existingAtPath.path && existingMain.derivativeDueAt) &&
        (!existingAtPath.displayable || (existingMain?.path === existingAtPath.path && !existingMain.thumbnailPath))
      );
      try {
        if (existingAtPath?.available && existingAtPath.fileVersion === file.fileVersion && !needsDerivativeIndexing) {
          activeFileIds.add(existingAtPath.id);
          affectedMediaIds.add(existingAtPath.mediaId);
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        const hash = await hashFile(file.filePath);
        const currentStat = await fs.promises.lstat(file.filePath, { bigint: true });
        if (!currentStat.isFile() || mediaFileVersion(currentStat) !== file.fileVersion) {
          throw new Error('File changed while it was being scanned.');
        }

        const hashMatches = filesByHash.get(hash) ?? [];
        const movedFile = hashMatches.find(
          (candidate) => candidate.path !== file.storedPath && !discoveredPaths.has(candidate.path)
        );
        if (!movedFile && existingAtPath?.hash === hash && !needsDerivativeIndexing) {
          await this.prisma.mediaFile.update({
            where: { id: existingAtPath.id },
            data: {
              size: file.size,
              modifiedAt: file.modifiedAt,
              fileVersion: file.fileVersion,
              available: true,
            },
          });
          activeFileIds.add(existingAtPath.id);
          affectedMediaIds.add(existingAtPath.mediaId);
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        const consumedFile = movedFile ?? existingAtPath;
        if (!consumedFile && hashMatches.some((candidate) => discoveredPaths.has(candidate.path))) {
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }

        const matchingMediaId = consumedFile ? undefined : mediaByHash.get(hash);
        const { duplicate, fileId, mediaId } = await this.mediaService.indexScannedFile({
          ...file,
          hash,
          existingFileId: consumedFile?.id,
          mediaId: matchingMediaId,
        });
        if (duplicate) {
          this.updateScanStatus({ skippedFiles: this.scanStatus.skippedFiles + 1 });
          continue;
        }
        this.updateScanStatus({
          ...(!movedFile && { indexedFiles: this.scanStatus.indexedFiles + 1 }),
          ...((movedFile || matchingMediaId) && { movedFiles: this.scanStatus.movedFiles + 1 }),
        });

        activeFileIds.add(fileId);
        affectedMediaIds.add(mediaId);
        if (consumedFile) {
          filesByHash.set(
            consumedFile.hash,
            (filesByHash.get(consumedFile.hash) ?? []).filter((candidate) => candidate.id !== consumedFile.id)
          );
        }
        const indexedFile = {
          id: fileId,
          path: file.storedPath,
          hash,
          size: BigInt(file.size),
          modifiedAt: file.modifiedAt,
          fileVersion: file.fileVersion,
          available: true,
          displayable: file.image,
          mediaId,
        };
        filesByPath.set(file.storedPath, indexedFile);
        filesByHash.set(hash, [...(filesByHash.get(hash) ?? []), indexedFile]);
      } catch (error) {
        if (existingAtPath) {
          failedExistingIds.add(existingAtPath.id);
        }
        failedPaths.add(file.storedPath);
        this.addFailure(file.storedPath);
        this.logger.warn(`Gallery scan could not index ${file.storedPath}`, error);
      } finally {
        this.updateScanStatus({
          processedFiles: this.scanStatus.processedFiles + 1,
          progress:
            this.scanStatus.totalFiles > 0
              ? Math.min(95, Math.floor(((this.scanStatus.processedFiles + 1) * 90) / this.scanStatus.totalFiles))
              : 0,
        });
      }
    }

    const unavailableIds = existingFiles
      .filter((file) => !activeFileIds.has(file.id) && !failedExistingIds.has(file.id) && !failedPaths.has(file.path))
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

  private organizationPathsEqual(first: string, second: string) {
    const normalizedFirst = path.resolve(first);
    const normalizedSecond = path.resolve(second);
    return process.platform === 'win32'
      ? normalizedFirst.toLowerCase() === normalizedSecond.toLowerCase()
      : normalizedFirst === normalizedSecond;
  }

  private async organizationTargetState(
    mediaId: string,
    file: OrganizationFile,
    sourcePath: string,
    targetPath: string,
    targetStoredPath: string
  ) {
    if (this.organizationPathsEqual(sourcePath, targetPath)) {
      return 'same';
    }

    let stats: fs.Stats;
    try {
      stats = await fs.promises.lstat(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 'free';
      }
      throw error;
    }

    if (!stats.isFile() || stats.isSymbolicLink()) {
      return 'collision';
    }

    const indexedTarget = await this.prisma.mediaFile.findFirst({
      where: { path: targetStoredPath },
      select: { mediaId: true },
    });
    if (indexedTarget && indexedTarget.mediaId !== mediaId) {
      return 'collision';
    }
    if (BigInt(stats.size) !== file.size || (await hashFile(targetPath)) !== file.hash) {
      return 'collision';
    }

    return 'reusable';
  }

  private async planMediaOrganization(groupId: string, media: OrganizationMedia): Promise<OrganizationPlan | null> {
    if (!media.files.length) {
      return null;
    }

    const main = media.files.find((file) => file.path === media.path) ?? media.files.find((file) => file.displayable);
    const mainFile = main ?? media.files[0];
    const baseStem = getMediaFileStem(mainFile.originalName);
    if (!baseStem || baseStem === '.' || baseStem === '..') {
      throw new Error('Media item has an invalid file stem.');
    }

    const suffixes = media.files.map((file) => {
      const fileStem = getMediaFileStem(file.originalName);
      if (
        !fileStem ||
        fileStem === '.' ||
        fileStem === '..' ||
        path.win32.basename(path.posix.basename(file.originalName)) !== file.originalName
      ) {
        throw new Error('Media item contains an unsafe file name.');
      }
      return file.originalName.slice(fileStem.length);
    });

    const capturedAt = media.capturedAt ?? media.createdAt;
    const directory = getUploadDirectory(groupId, capturedAt);
    const year = String(capturedAt.getUTCFullYear());
    const month = String(capturedAt.getUTCMonth() + 1).padStart(2, '0');
    await fs.promises.mkdir(directory, { recursive: true });
    const safeDirectory = await resolveStorageGroupPathAsync(groupId, '_media', year, month);
    if (!this.organizationPathsEqual(directory, safeDirectory)) {
      throw new Error('Organization target directory is outside its group.');
    }

    for (let collisionIndex = 0; ; collisionIndex += 1) {
      const candidateStem = collisionIndex === 0 ? baseStem : `${baseStem} (${collisionIndex})`;
      const targetNames = suffixes.map((suffix) => `${candidateStem}${suffix}`);
      if (new Set(targetNames.map((name) => name.toLowerCase())).size !== targetNames.length) {
        throw new Error('Media item resolves to duplicate target names.');
      }

      const moves: OrganizationMove[] = [];
      let collision = false;
      for (let index = 0; index < media.files.length; index += 1) {
        const file = media.files[index];
        const targetName = targetNames[index];
        const sourcePath = resolveStoredMediaPath(groupId, file.path);
        const targetPath = await resolveStorageGroupPathAsync(groupId, '_media', year, month, targetName);
        const targetStoredPath = getStoredMediaPath(targetPath);
        const state = await this.organizationTargetState(media.id, file, sourcePath, targetPath, targetStoredPath);
        if (state === 'collision') {
          collision = true;
          break;
        }
        moves.push({ file, sourcePath, targetPath, targetStoredPath, targetName });
      }
      if (collision) {
        continue;
      }

      const mainMove = moves.find((move) => move.file.id === mainFile.id);
      if (!mainMove) {
        throw new Error('Media main file is missing from the organization plan.');
      }
      const stemKey = getStemKeyForStoredPath(mainMove.targetStoredPath, groupId);
      const stemOwner = await this.prisma.media.findUnique({
        where: { groupId_stemKey: { groupId, stemKey } },
        select: { id: true },
      });
      if (stemOwner && stemOwner.id !== media.id) {
        continue;
      }

      return {
        collisionRenamed: collisionIndex > 0,
        moves,
        mainMove,
        stemKey,
        alreadyOrganized: moves.every((move) => this.organizationPathsEqual(move.sourcePath, move.targetPath)),
      };
    }
  }

  private async verifyOrganizedFile(file: OrganizationFile, filePath: string) {
    const stats = await fs.promises.lstat(filePath);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new Error('Organization target is not a regular file.');
    }
    if (BigInt(stats.size) !== file.size || (await hashFile(filePath)) !== file.hash) {
      throw new Error('Organization target changed or contains different content.');
    }
    return stats;
  }

  private async moveOrganizationFile(move: OrganizationMove) {
    if (this.organizationPathsEqual(move.sourcePath, move.targetPath)) {
      return (await this.verifyOrganizedFile(move.file, move.targetPath)).mtime;
    }

    let sourceStats: fs.Stats | null = null;
    try {
      sourceStats = await fs.promises.lstat(move.sourcePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    if (sourceStats) {
      if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) {
        throw new Error('Organization source is not a regular file.');
      }
      if (BigInt(sourceStats.size) !== move.file.size || (await hashFile(move.sourcePath)) !== move.file.hash) {
        throw new Error('Organization source changed during the scan.');
      }
    }

    let targetExists = false;
    try {
      await this.verifyOrganizedFile(move.file, move.targetPath);
      targetExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    if (!targetExists) {
      if (!sourceStats) {
        throw new Error('Neither the organization source nor target is available.');
      }
      await fs.promises.copyFile(move.sourcePath, move.targetPath, fs.constants.COPYFILE_EXCL);
      try {
        await this.verifyOrganizedFile(move.file, move.targetPath);
      } catch (error) {
        await fs.promises.rm(move.targetPath, { force: true });
        throw error;
      }
    } else if (!sourceStats) {
      return (await this.verifyOrganizedFile(move.file, move.targetPath)).mtime;
    }

    try {
      await this.verifyOrganizedFile(move.file, move.sourcePath);
    } catch (error) {
      if (!targetExists) {
        await fs.promises.rm(move.targetPath, { force: true });
      }
      throw error;
    }
    let targetStats: fs.Stats;
    try {
      targetStats = await this.verifyOrganizedFile(move.file, move.targetPath);
    } catch (error) {
      if (!targetExists) {
        await fs.promises.rm(move.targetPath, { force: true });
      }
      throw error;
    }

    try {
      await fs.promises.unlink(move.sourcePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return (await this.verifyOrganizedFile(move.file, move.targetPath)).mtime;
      }
      if (!targetExists) {
        await fs.promises.rm(move.targetPath, { force: true });
      }
      throw error;
    }

    return targetStats.mtime;
  }

  private async persistOrganizedMedia(
    groupId: string,
    media: OrganizationMedia,
    plan: OrganizationPlan,
    modifiedAtByFileId: Map<string, Date>
  ) {
    const { mainMove } = plan;
    // Moving the same main file leaves its hash-based derivatives in place.
    let thumbnailPath: string | undefined;
    if (
      !media.derivativeDueAt &&
      mainMove.file.displayable &&
      (!media.thumbnailPath || mainMove.file.path !== media.path)
    ) {
      const target = getStoredThumbnailPathForMedia({
        groupId,
        capturedAt: media.capturedAt,
        hash: mainMove.file.hash,
      });
      try {
        await this.assets.generate({ mediaPath: mainMove.targetPath, thumbnailPath: target });
        thumbnailPath = target;
      } catch (error) {
        this.logDerivativeFailure(mainMove.targetStoredPath, 'create derivatives', error);
      }
    }

    await this.prisma.$transaction([
      ...plan.moves.map((move) =>
        this.prisma.mediaFile.update({
          where: { id: move.file.id },
          data: {
            originalName: move.targetName,
            path: move.targetStoredPath,
            modifiedAt: modifiedAtByFileId.get(move.file.id),
            available: true,
          },
        })
      ),
      this.prisma.media.update({
        where: { id: media.id },
        data: {
          path: mainMove.targetStoredPath,
          hash: mainMove.file.hash,
          stemKey: plan.stemKey,
          thumbnailPath,
        },
      }),
    ]);
  }

  private logDerivativeFailure(filePath: string, operation: string, error: unknown) {
    this.logger.warn(
      `Gallery scan could not ${operation} for ${filePath}${formatErrorCode(error)}; indexing continued.`
    );
  }

  private async organizeGroupFiles(groupId: string, failedPaths: Set<string>) {
    const mediaItems = await this.prisma.media.findMany({
      where: { groupId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        path: true,
        thumbnailPath: true,
        derivativeDueAt: true,
        capturedAt: true,
        createdAt: true,
        files: {
          where: { available: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            originalName: true,
            path: true,
            hash: true,
            size: true,
            displayable: true,
          },
        },
      },
    });

    let processedItems = 0;
    for (const media of mediaItems) {
      try {
        if (!media.files.length || media.files.some((file) => failedPaths.has(file.path))) {
          this.updateScanStatus({ skippedItems: this.scanStatus.skippedItems + 1 });
          continue;
        }

        const plan = await this.planMediaOrganization(groupId, media);
        if (!plan || plan.alreadyOrganized) {
          this.updateScanStatus({ skippedItems: this.scanStatus.skippedItems + 1 });
          continue;
        }

        const modifiedAtByFileId = new Map<string, Date>();
        for (const move of plan.moves) {
          modifiedAtByFileId.set(move.file.id, await this.moveOrganizationFile(move));
        }
        await this.persistOrganizedMedia(groupId, media, plan, modifiedAtByFileId);
        this.updateScanStatus({
          movedItems: this.scanStatus.movedItems + 1,
          collisionRenamedItems: this.scanStatus.collisionRenamedItems + (plan.collisionRenamed ? 1 : 0),
        });
      } catch (error) {
        this.updateScanStatus({ failedItems: this.scanStatus.failedItems + 1 });
        this.addFailure(media.path, 'api.galleryScanOrganizeFailed');
        this.logger.warn(`Gallery scan could not organize ${media.path}`, error);
      } finally {
        processedItems += 1;
        this.updateScanStatus({
          progress: mediaItems.length ? Math.min(99, 95 + Math.floor((processedItems * 4) / mediaItems.length)) : 99,
        });
      }
    }
  }

  private async runScan(userId: string) {
    try {
      type Move = { id: string; groupId: string; path: string; deletedAt: Date | null; version: string };
      let moves: Move[] = [];
      if (this.scanStatus.reset) {
        // Only carry forward destinations present at reset. Never adopt a later duplicate by hash.
        [moves] = await this.prisma.$transaction([
          this.prisma.$queryRaw<Move[]>`
            SELECT DISTINCT m.id, m."groupId", m.path, m."deletedAt", r."movedToVersion" AS version
            FROM "DeviceMediaReceipt" r JOIN "Media" m ON m.id = r."movedToId" AND m."groupId" = r."movedToGroupId"
          `,
          this.prisma.album.deleteMany(),
          this.prisma.media.deleteMany(),
        ]);
      }

      const groups = await this.prisma.group.findMany({ select: { id: true, ownerId: true } });
      const { filesByGroup, failedPaths } = await this.discoverFiles(groups);
      this.updateScanStatus({ phase: 'hashing' });
      for (const [groupId, files] of filesByGroup) {
        await this.processGroupFiles(groupId, files, failedPaths);
      }
      for (const move of moves) {
        const destination = await this.prisma.media.findUnique({
          where: {
            groupId_stemKey: { groupId: move.groupId, stemKey: getStemKeyForStoredPath(move.path, move.groupId) },
          },
          include: { files: true },
        });
        if (!destination || destination.path !== move.path || mediaContentVersion(destination.files) !== move.version)
          continue;
        await this.prisma.$transaction(async (tx) => {
          const { count } = await tx.deviceMediaReceipt.updateMany({
            where: { movedToId: move.id, movedToGroupId: move.groupId, movedToVersion: move.version },
            data: { movedToId: destination.id },
          });
          if (count && move.deletedAt) {
            await tx.media.update({ where: { id: destination.id }, data: { deletedAt: move.deletedAt } });
          }
        });
      }
      if (this.scanStatus.mode === 'index-and-organize') {
        this.updateScanStatus({ phase: 'organizing', progress: 95 });
        for (const groupId of filesByGroup.keys()) {
          await this.organizeGroupFiles(groupId, failedPaths);
        }
      }
      if (this.scanStatus.reset) {
        await this.deviceMedia.reconcileAfterIndexReset();
      }
      this.updateScanStatus({ phase: 'reconciling', progress: 99 });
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
        errorKey: 'api.galleryScanFailed',
        completedAt: new Date(),
      });
    }

    const scan = this.scanStatus;
    try {
      const recipient = await this.prisma.user.findUnique({
        where: { id: userId, role: { in: ['owner', 'admin'] }, disabledAt: null, deletedAt: null },
        select: { id: true },
      });
      if (!recipient) return;
      await this.notifications.record(userId, scan.startedAt!.toISOString(), {
        kind: 'scan',
        mode: scan.mode,
        processed: scan.processedFiles,
        indexed: scan.indexedFiles,
        moved: scan.movedFiles + scan.movedItems,
        skipped: scan.skippedFiles + scan.skippedItems,
        failed: scan.failures.length,
        unrecognized: scan.unknownRoots.length,
        error: scan.status === 'failed',
      });
    } catch {
      this.logger.warn('Could not save Gallery scan notification');
    }
  }

  private async galleryScope(query: FindGalleryImagesRequest, user: TokenPayload) {
    const parent =
      query.parentAlbumId && !query.trash
        ? await this.albumService.findAccessibleAlbumOrThrow(query.parentAlbumId, user, GroupAccess.read)
        : null;
    const included = uniqueIds(query.groupIds);
    const excluded = uniqueIds(query.excludedGroupIds);
    const where = {
      ...this.groupAccess.accessibleGroupFilter(user),
      id: { equals: parent?.groupId, in: included.length ? included : undefined, notIn: excluded },
    };
    return { parent, where };
  }

  async timeline(query: FindGalleryImagesRequest, user: TokenPayload): Promise<GalleryTimelineGroup[]> {
    const { where } = await this.galleryScope(query, user);
    return this.prisma.$transaction(
      async (db) => {
        const groups = await db.group.findMany({ where, select: { id: true } });
        if (!groups.length) return [];
        return db.$queryRaw<GalleryTimelineGroup[]>(
          galleryPageQuery(
            query,
            groups.map(({ id }) => id)
          )
        );
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  async findAll(query: FindGalleryImagesRequest, user: TokenPayload): Promise<GalleryImagePageResponse> {
    const take = this.resolvePageSize(query.take);
    const { parent, where } = await this.galleryScope(query, user);

    // Keep the selected keys and the hydrated dates, memberships and permissions
    // on one snapshot. The next request always resolves access again.
    return this.prisma.$transaction(
      async (db) => {
        const groups = await db.group.findMany({ where, select: { id: true } });
        if (!groups.length) return { items: [], hasMore: false };
        const rows = await db.$queryRaw<GalleryRow[]>(
          galleryPageQuery(
            query,
            groups.map((group) => group.id),
            take + 1
          )
        );
        const hasMore = rows.length > take;
        const page = rows.slice(0, take);
        const photoIds = page.filter((row) => row.type === 'photo').map((row) => row.id);
        const albumIds = page.filter((row) => row.type === 'album').map((row) => row.id);
        const directIds = new Set(page.filter((row) => row.direct).map((row) => row.id));
        const photos = photoIds.length
          ? await db.media.findMany({
              where: { id: { in: photoIds } },
              select: { ...MEDIA_SUMMARY_SELECT, deletedAt: true },
            })
          : [];
        const albums = await this.albumService.findGalleryAlbums(db, albumIds);

        // Storage paths remain private and IDs may overlap across the two tables.
        const photoItems = photos.map((photo) => ({
          item: {
            ...this.mediaService.toGalleryImageResponse(photo),
            mainSize: query.includeMainSizes
              ? Number(photo.files.find((file) => file.role === 'main' && file.available)?.size) || undefined
              : undefined,
            ...(parent && directIds.has(photo.id) ? { parentAlbumId: parent.id } : {}),
          },
          source: photo,
        }));
        const albumItems = albums.map((album) => ({
          item: this.albumService.toGalleryItemResponse(album),
          source: album.media[0],
        }));
        const tiles = [...photoItems, ...albumItems];
        const paths = tiles.flatMap(({ source }) =>
          source?.thumbnailPath && !source.derivativeDueAt ? [source.thumbnailPath] : []
        );
        const thumbnails = paths.length
          ? await db.mediaDerivative.findMany({
              where: { path: { in: paths } },
              select: { path: true, thumbnailVersion: true, thumbHash: true },
            })
          : [];
        const byPath = new Map(thumbnails.map((thumbnail) => [thumbnail.path, thumbnail]));
        const items = tiles
          .map(({ item, source }) => {
            const thumbnail =
              !source?.derivativeDueAt && source?.thumbnailPath ? byPath.get(source.thumbnailPath) : undefined;
            if (thumbnail?.thumbnailVersion) item.thumbnailVersion = thumbnail.thumbnailVersion;
            if (thumbnail?.thumbHash) item.thumbHash = thumbnail.thumbHash;
            return item;
          })
          .sort(compareGalleryItems);
        return { items, hasMore, nextCursor: hasMore ? galleryCursor(page[take - 1]) : undefined };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}
