import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from '@/services/album.service';
import { MediaService } from '@/services/media.service';
import * as fs from 'fs';
import * as path from 'path';
import { locks } from 'node:worker_threads';
import {
  getMediaFileStem,
  numberedFilename,
  uniqueIds,
  type ApiMessageKey,
  isSupportedMedia,
} from '@repo/shared/common';
import {
  type FindGalleryImagesRequest,
  type GalleryImagePageResponse,
  type GalleryTimelineGroup,
  type GalleryScanRequest,
  type GalleryScanResponse,
  type GalleryStatsResponse,
  type StorageUsage,
  Prisma,
  type TokenPayload,
} from '@repo/shared/server';
import {
  componentSuffixes,
  getStoredMediaPath,
  getStoredThumbnailPathForMedia,
  getStemKeyForStoredFile,
  getStemKeyForStoredPath,
  getUploadDirectory,
  hashFile,
  mediaContentVersion,
  mediaDateParts,
  mediaFileVersion,
  isIgnoredFile,
  listFilesRecursive,
  resolveStoredMediaPath,
} from '@/common/media-assets';
import { environment } from '@/common/env.validation';
import { formatErrorCode, ignoreMissing } from '@/common/utils';
import { ShelfAccessService } from './shelf-access.service';
import { resolveStorageShelfPathAsync } from '@/common/shelf-path';
import { galleryCursor, galleryPageQuery, type GalleryRow } from '@/common/gallery-page';
import { Err } from '@/common/api-message';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaService } from './device-media.service';
import { NotificationsService } from './notifications.service';

type ScannedFile = {
  shelfId: string;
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

const organizationSelect = {
  id: true,
  path: true,
  thumbnailPath: true,
  derivativeDueAt: true,
  capturedAt: true,
  files: {
    where: { available: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, originalName: true, path: true, hash: true, size: true, displayable: true },
  },
} satisfies Prisma.MediaSelect;

type OrganizationMedia = Prisma.MediaGetPayload<{ select: typeof organizationSelect }>;
type OrganizationFile = OrganizationMedia['files'][number];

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
  imageFiles: 0,
  sidecarFiles: 0,
  otherFiles: 0,
  indexedFiles: 0,
  movedFiles: 0,
  movedItems: 0,
  collisionRenamedItems: 0,
  skippedFiles: 0,
  skippedItems: 0,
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
    private readonly shelfAccess: ShelfAccessService,
    private readonly assets: MediaDerivativesService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly notifications: NotificationsService
  ) {}

  async getStats(user: TokenPayload): Promise<GalleryStatsResponse> {
    const ids = await this.shelfAccess.findAccessibleShelfIds(user);
    // Include empty shelves so Files and Gallery can agree on the scope of the totals.
    const shelves = new Map(
      ids.map((shelfId) => [shelfId, { shelfId, files: { count: 0, bytes: 0 }, trash: { count: 0, bytes: 0 } }])
    );
    if (ids.length) {
      // Available sidecars count in the same bucket as their parent.
      const rows = await this.prisma.$queryRaw<(StorageUsage & { shelfId: string; trashed: boolean })[]>`
        SELECT m."shelfId", m."deletedAt" IS NOT NULL AS trashed, count(*)::int AS count, sum(f.size)::float8 AS bytes
        FROM "Media" m JOIN "MediaFile" f ON f."mediaId" = m.id
        WHERE f.available AND m."shelfId" IN (${Prisma.join(ids)})
        GROUP BY m."shelfId", trashed`;
      for (const { shelfId, trashed, count, bytes } of rows) {
        shelves.get(shelfId)![trashed ? 'trash' : 'files'] = { count, bytes };
      }
    }
    return {
      shelves: [...shelves.values()],
      derivatives: user.role === 'owner' ? await this.assets.storage() : undefined,
    };
  }

  getScanStatus(): GalleryScanResponse {
    const scan = this.scanStatus;
    // Progress polls need only counters. Keep the report for the final response.
    return structuredClone(
      scan.status === 'running' ? { ...scan, failures: [], reservedRoots: [], unknownRoots: [] } : scan
    );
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
      // Discovery, index reset and organization must never see a partially staged purge.
      void locks.request('gallery-scan', () => this.runScan(userId));
    });

    return this.getScanStatus();
  }

  private addFailure(path: string, messageKey: ApiMessageKey = 'api.galleryScanFileFailed') {
    this.scanStatus.failures.push({ path, messageKey });
    this.logger.warn(`Gallery scan failed for ${path}: ${messageKey}`);
  }

  private async discoverFiles(shelves: Array<{ id: string; ownerId: string }>) {
    const rootEntries = await fs.promises.readdir(environment.storagePath).catch(ignoreMissing);
    const shelfIds = new Set(shelves.map((shelf) => shelf.id));
    const scan = this.scanStatus;
    for (const name of rootEntries ?? []) {
      if (shelfIds.has(name)) continue;
      if (name.startsWith('_')) scan.reservedRoots.push(name);
      else scan.unknownRoots.push(name);
    }

    const filesByShelf = new Map<string, ScannedFile[]>();
    let totalFiles = 0;
    let imageFiles = 0;
    let sidecarFiles = 0;
    const failedPaths = new Set<string>();
    for (const shelf of shelves) {
      let shelfPath: string;
      let shelfFiles: string[];
      try {
        shelfPath = await resolveStorageShelfPathAsync(shelf.id);
        shelfFiles = await listFilesRecursive(shelfPath);
      } catch (error) {
        this.addFailure(shelf.id, 'api.galleryScanShelfFailed');
        this.logger.warn(`Gallery scan could not read shelf ${shelf.id}`, error);
        continue;
      }

      const imageStems = new Set<string>();
      const inspect = async (filePath: string): Promise<ScannedFile | undefined> => {
        if (isIgnoredFile(filePath)) {
          scan.skippedFiles++;
          return;
        }

        try {
          const stats = await fs.promises.lstat(filePath, { bigint: true });
          if (!stats.isFile() || stats.nlink !== 1n) {
            scan.skippedFiles++;
            return;
          }

          const stemKey = getStemKeyForStoredFile(filePath, shelfPath);
          const image = isSupportedMedia(filePath);
          if (image) imageStems.add(stemKey);
          return {
            shelfId: shelf.id,
            ownerId: shelf.ownerId,
            filePath,
            storedPath: getStoredMediaPath(filePath),
            originalName: path.basename(filePath),
            stemKey,
            size: Number(stats.size),
            modifiedAt: stats.mtime,
            fileVersion: mediaFileVersion(stats),
            image,
          };
        } catch (error) {
          const storedPath = getStoredMediaPath(filePath);
          this.addFailure(storedPath);
          failedPaths.add(storedPath);
          this.logger.warn(`Gallery scan could not inspect ${storedPath}`, error);
        }
      };

      // Bound filesystem work and preserve discovery order when choosing among duplicates.
      const discovered: ScannedFile[] = [];
      for (let i = 0; i < shelfFiles.length; i += 16) {
        const batch = await Promise.all(shelfFiles.slice(i, i + 16).map(inspect));
        for (const file of batch) if (file) discovered.push(file);
      }
      for (const file of discovered) {
        if (file.image) imageFiles++;
        else if (imageStems.has(file.stemKey)) sidecarFiles++;
      }
      totalFiles += discovered.length;
      filesByShelf.set(shelf.id, discovered);
    }

    Object.assign(scan, {
      totalFiles,
      imageFiles,
      sidecarFiles,
      otherFiles: totalFiles - imageFiles - sidecarFiles,
    });
    return { filesByShelf, failedPaths };
  }

  private async processShelfFiles(shelfId: string, files: ScannedFile[], failedPaths: Set<string>) {
    const scan = this.scanStatus;
    const discoveredPaths = new Set(files.map((file) => file.storedPath));
    const existingFiles = await this.prisma.mediaFile.findMany({
      where: { media: { shelfId } },
      select: {
        id: true,
        path: true,
        hash: true,
        fileVersion: true,
        available: true,
        displayable: true,
        mediaId: true,
      },
    });
    const existingMedia = await this.prisma.media.findMany({
      where: { shelfId },
      select: { id: true, hash: true, path: true, thumbnailPath: true, derivativeDueAt: true },
    });
    const filesByPath = new Map(existingFiles.map((file) => [file.path, file]));
    const filesByHash = Map.groupBy(existingFiles, (file) => file.hash);
    const mediaByHash = new Map(existingMedia.map((media) => [media.hash, media.id]));
    const mediaById = new Map(existingMedia.map((media) => [media.id, media]));
    const activeFileIds = new Set<string>();
    const indexedHashes = new Set<string>();
    const affectedMediaIds = new Set<string>();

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
          scan.skippedFiles++;
          continue;
        }

        const hash = await hashFile(file.filePath);
        const currentStat = await fs.promises.lstat(file.filePath, { bigint: true });
        if (!currentStat.isFile() || currentStat.nlink !== 1n || mediaFileVersion(currentStat) !== file.fileVersion) {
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
          scan.skippedFiles++;
          continue;
        }

        const consumedFile = movedFile ?? existingAtPath;
        // Each discovered path is visited once. Only the hash is needed to spot later copies.
        if (!consumedFile && (hashMatches.length || indexedHashes.has(hash))) {
          scan.skippedFiles++;
          continue;
        }

        const matchingMediaId = consumedFile ? undefined : mediaByHash.get(hash);
        const { duplicate, mediaId, finalized } = await this.mediaService.indexScannedFile({
          ...file,
          hash,
          existingFileId: consumedFile?.id,
          mediaId: matchingMediaId,
        });
        if (duplicate) {
          scan.skippedFiles++;
          continue;
        }
        if (!movedFile) scan.indexedFiles++;
        if (movedFile || matchingMediaId) scan.movedFiles++;

        indexedHashes.add(hash);
        // A new single-file item already has its main file. A later companion will enqueue it.
        if (!finalized) affectedMediaIds.add(mediaId);
        if (consumedFile) {
          activeFileIds.add(consumedFile.id);
          filesByHash.set(
            consumedFile.hash,
            (filesByHash.get(consumedFile.hash) ?? []).filter((candidate) => candidate.id !== consumedFile.id)
          );
        }
      } catch (error) {
        failedPaths.add(file.storedPath);
        this.addFailure(file.storedPath);
        this.logger.warn(`Gallery scan could not index ${file.storedPath}`, error);
      } finally {
        scan.processedFiles++;
        scan.progress = Math.floor((scan.processedFiles * 90) / scan.totalFiles);
      }
    }

    const unavailableIds = new Set<string>();
    for (const file of existingFiles) {
      if (!file.available || activeFileIds.has(file.id) || failedPaths.has(file.path)) continue;
      affectedMediaIds.add(file.mediaId);
      unavailableIds.add(file.id);
    }

    await this.mediaService.finalizeScannedMedia(shelfId, affectedMediaIds, unavailableIds);
  }

  private async organizationCollision(mediaId: string, move: OrganizationMove) {
    const { file, sourcePath, targetPath, targetStoredPath } = move;
    if (!path.relative(sourcePath, targetPath)) return false;
    const stats = await fs.promises.lstat(targetPath).catch(ignoreMissing);
    if (!stats) return false;
    if (!stats.isFile() || stats.nlink !== 1) return true;

    const indexedTarget = await this.prisma.mediaFile.findFirst({
      where: { path: targetStoredPath },
      select: { mediaId: true },
    });
    if (indexedTarget && indexedTarget.mediaId !== mediaId) return true;
    return BigInt(stats.size) !== file.size || (await hashFile(targetPath)) !== file.hash;
  }

  private async planMediaOrganization(shelfId: string, media: OrganizationMedia): Promise<OrganizationPlan> {
    const main = media.files.find((file) => file.path === media.path) ?? media.files.find((file) => file.displayable);
    const mainFile = main ?? media.files[0];
    const baseStem = getMediaFileStem(mainFile.originalName);
    const suffixes = componentSuffixes(
      media.files.map((file) => file.originalName),
      () => new Error('Media item contains unsafe or duplicate file names.')
    );
    const directory = getUploadDirectory(shelfId, media.capturedAt);
    const segments = ['_media', ...mediaDateParts(media.capturedAt)];
    await fs.promises.mkdir(directory, { recursive: true });
    const safeDirectory = await resolveStorageShelfPathAsync(shelfId, ...segments);
    if (path.relative(directory, safeDirectory)) {
      throw new Error('Organization target directory is outside its shelf.');
    }

    for (let collisionIndex = 0; ; collisionIndex += 1) {
      const candidateStem = numberedFilename(baseStem, collisionIndex, true);
      const moves: OrganizationMove[] = [];
      for (const [index, file] of media.files.entries()) {
        const targetName = candidateStem + suffixes[index];
        const sourcePath = resolveStoredMediaPath(shelfId, file.path);
        const targetPath = await resolveStorageShelfPathAsync(shelfId, ...segments, targetName);
        const targetStoredPath = getStoredMediaPath(targetPath);
        const move = { file, sourcePath, targetPath, targetStoredPath, targetName };
        if (await this.organizationCollision(media.id, move)) break;
        moves.push(move);
      }
      if (moves.length !== media.files.length) continue;

      const mainMove = moves[media.files.indexOf(mainFile)];
      const stemKey = getStemKeyForStoredPath(mainMove.targetStoredPath, shelfId);
      const stemOwner = await this.prisma.media.findUnique({
        where: { shelfId_stemKey: { shelfId, stemKey } },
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
        alreadyOrganized: moves.every((move) => !path.relative(move.sourcePath, move.targetPath)),
      };
    }
  }

  private async verifyOrganizedFile(file: OrganizationFile, filePath: string) {
    const stats = await fs.promises.lstat(filePath, { bigint: true });
    if (!stats.isFile() || stats.nlink !== 1n) {
      throw new Error('Organization path is not a regular file.');
    }
    const fileVersion = mediaFileVersion(stats);
    if (
      stats.size !== file.size ||
      (await hashFile(filePath)) !== file.hash ||
      mediaFileVersion(await fs.promises.lstat(filePath, { bigint: true })) !== fileVersion
    ) {
      throw new Error('Organization file changed or contains different content.');
    }
    return { modifiedAt: stats.mtime, fileVersion };
  }

  private async moveOrganizationFile(move: OrganizationMove) {
    const { file, sourcePath, targetPath } = move;
    const verifyTarget = () => this.verifyOrganizedFile(file, targetPath);
    if (!path.relative(sourcePath, targetPath)) return verifyTarget();

    const sourceStats = await this.verifyOrganizedFile(file, sourcePath).catch(ignoreMissing);
    if (!sourceStats) return verifyTarget();
    const existing = await verifyTarget().catch(ignoreMissing);

    const rollback = async (error: unknown): Promise<never> => {
      if (!existing) await fs.promises.rm(targetPath, { force: true });
      throw error;
    };
    if (!existing) {
      await fs.promises.copyFile(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
      await verifyTarget().catch(rollback);
    }
    await this.verifyOrganizedFile(file, sourcePath).catch(rollback);
    const target = await verifyTarget().catch(rollback);
    try {
      await fs.promises.unlink(sourcePath);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return verifyTarget();
      return rollback(error);
    }
  }

  private async organizeMedia(shelfId: string, media: OrganizationMedia, plan: OrganizationPlan) {
    const updates = [];
    for (const move of plan.moves) {
      const verified = await this.moveOrganizationFile(move);
      updates.push(
        this.prisma.mediaFile.update({
          where: { id: move.file.id },
          data: { originalName: move.targetName, path: move.targetStoredPath, ...verified, available: true },
        })
      );
    }

    const { mainMove } = plan;
    // Moving the same main file leaves its hash-based derivatives in place.
    let thumbnailPath: string | undefined;
    if (
      !media.derivativeDueAt &&
      mainMove.file.displayable &&
      (!media.thumbnailPath || mainMove.file.path !== media.path)
    ) {
      const target = getStoredThumbnailPathForMedia({
        shelfId,
        capturedAt: media.capturedAt,
        hash: mainMove.file.hash,
      });
      try {
        await this.assets.generate({ mediaPath: mainMove.targetPath, thumbnailPath: target });
        thumbnailPath = target;
      } catch (error) {
        this.logger.warn(
          `Gallery scan could not create derivatives for ${mainMove.targetStoredPath}${formatErrorCode(error)}; indexing continued.`
        );
      }
    }

    await this.prisma.$transaction([
      ...updates,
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

  private async organizeShelfFiles(shelfId: string, failedPaths: Set<string>) {
    const scan = this.scanStatus;
    const mediaItems = await this.prisma.media.findMany({
      where: { shelfId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: organizationSelect,
    });

    let processedItems = 0;
    for (const media of mediaItems) {
      try {
        if (!media.files.length || media.files.some((file) => failedPaths.has(file.path))) {
          scan.skippedItems++;
          continue;
        }

        const plan = await this.planMediaOrganization(shelfId, media);
        if (plan.alreadyOrganized) {
          scan.skippedItems++;
          continue;
        }

        await this.organizeMedia(shelfId, media, plan);
        scan.movedItems++;
        if (plan.collisionRenamed) scan.collisionRenamedItems++;
      } catch (error) {
        scan.failedItems++;
        this.addFailure(media.path, 'api.galleryScanOrganizeFailed');
        this.logger.warn(`Gallery scan could not organize ${media.path}`, error);
      } finally {
        processedItems += 1;
        scan.progress = 95 + Math.floor((processedItems * 4) / mediaItems.length);
      }
    }
  }

  private async runScan(userId: string) {
    const scan = this.scanStatus;
    try {
      type Move = { id: string; shelfId: string; path: string; deletedAt: Date | null; version: string };
      let moves: Move[] = [];
      if (scan.reset) {
        // Only carry forward destinations present at reset. Never adopt a later duplicate by hash.
        [moves] = await this.prisma.$transaction([
          this.prisma.$queryRaw<Move[]>`
            SELECT DISTINCT m.id, m."shelfId", m.path, m."deletedAt", r."movedToVersion" AS version
            FROM "DeviceMediaReceipt" r JOIN "Media" m ON m.id = r."movedToId" AND m."shelfId" = r."movedToShelfId"
          `,
          this.prisma.album.deleteMany(),
          this.prisma.media.deleteMany(),
        ]);
      }

      const shelves = await this.prisma.shelf.findMany({ select: { id: true, ownerId: true } });
      const { filesByShelf, failedPaths } = await this.discoverFiles(shelves);
      scan.phase = 'hashing';
      for (const [shelfId, files] of filesByShelf) {
        await this.processShelfFiles(shelfId, files, failedPaths);
        files.length = 0; // Organization only needs the shelf IDs.
      }
      for (const move of moves) {
        const destination = await this.prisma.media.findUnique({
          where: {
            shelfId_stemKey: { shelfId: move.shelfId, stemKey: getStemKeyForStoredPath(move.path, move.shelfId) },
          },
          include: { files: true },
        });
        if (!destination || destination.path !== move.path || mediaContentVersion(destination.files) !== move.version)
          continue;
        await this.prisma.$transaction(async (tx) => {
          const { count } = await tx.deviceMediaReceipt.updateMany({
            where: { movedToId: move.id, movedToShelfId: move.shelfId, movedToVersion: move.version },
            data: { movedToId: destination.id },
          });
          if (count && move.deletedAt) {
            await tx.media.update({ where: { id: destination.id }, data: { deletedAt: move.deletedAt } });
          }
        });
      }
      if (scan.mode === 'index-and-organize') {
        scan.phase = 'organizing';
        scan.progress = 95;
        for (const shelfId of filesByShelf.keys()) {
          await this.organizeShelfFiles(shelfId, failedPaths);
        }
      }
      if (scan.reset) {
        await this.deviceMedia.reconcileAfterIndexReset();
      }
      scan.status = 'completed';
      scan.phase = 'completed';
      scan.progress = 100;
    } catch (error) {
      this.logger.error('Gallery scan failed', error instanceof Error ? error.stack : String(error));
      scan.status = 'failed';
      scan.phase = 'failed';
      scan.errorKey = 'api.galleryScanFailed';
    }
    scan.completedAt = new Date();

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

  // Keep the selected keys and the hydrated dates, memberships and permissions
  // on one snapshot. The next request always resolves access again.
  private async readGallery<T>(
    query: FindGalleryImagesRequest,
    user: TokenPayload,
    read: (db: Prisma.TransactionClient, shelves: string[]) => Promise<T>
  ) {
    const parent = query.parentAlbumId
      ? await this.albumService.findAccessibleAlbumOrThrow(query.parentAlbumId, user, 'read')
      : null;
    const included = uniqueIds(query.shelfIds);
    const excluded = uniqueIds(query.excludedShelfIds);
    const where = {
      ...this.shelfAccess.accessibleShelfFilter(user),
      id: { equals: parent?.shelfId, in: included.length ? included : undefined, notIn: excluded },
    };
    return this.prisma.$transaction(
      async (db) => {
        const shelves = await db.shelf.findMany({ where, select: { id: true } });
        return read(
          db,
          shelves.map(({ id }) => id)
        );
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  timeline(query: FindGalleryImagesRequest, user: TokenPayload): Promise<GalleryTimelineGroup[]> {
    return this.readGallery(query, user, async (db, shelves) =>
      shelves.length ? db.$queryRaw<GalleryTimelineGroup[]>(galleryPageQuery(query, shelves)) : []
    );
  }

  findAll(query: FindGalleryImagesRequest, user: TokenPayload): Promise<GalleryImagePageResponse> {
    const take = query.take ?? 50;
    return this.readGallery(query, user, async (db, shelves) => {
      if (!shelves.length) return { items: [], hasMore: false };
      const rows = await db.$queryRaw<GalleryRow[]>(galleryPageQuery(query, shelves, take + 1));
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      const items = await this.mediaService.galleryTiles(db, page, query);
      return { items, hasMore, nextCursor: hasMore ? galleryCursor(page[take - 1]) : undefined };
    });
  }
}
