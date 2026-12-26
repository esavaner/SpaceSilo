import { Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { fileComparator, fileExtensionLabel, getFileMimeType, numberedFilename } from '@repo/shared/common';
import {
  type Prisma,
  type ArchiveSelectionRequest,
  MoveOrCopyFileRequest,
  CheckFileRequest,
  CreateEntryRequest,
  DownloadArchiveRequest,
  FileLookupRequest,
  type FileActionResponse,
  type FileEntryResponse,
  type FileTransferResponse,
  type FileInfoResponse,
  type FileUploadCheckResponse,
  type FileUploadResponse,
  type FileViewerResponse,
  FindAllFilesRequest,
  type GalleryArchiveEntry,
  type ReadGalleryChunkRequest,
  FilePathRequest,
  type FileSearchResponse,
  SearchFilesRequest,
  type TokenPayload,
  type TransferAction,
  UploadFileRequest,
} from '@repo/shared/server';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import { assertSameEntry, childPath, FileScope, moveExclusive, reserveDirectoryForMove } from '@/common/file-scope';
import { fileManifest, fileVersion, listingVersion } from '@/common/file-manifest';
import {
  inspect,
  listEntries,
  prepareTransfer,
  publish,
  purge,
  type RecordPublication,
} from '@/common/file-operations';
import * as path from 'path';
import { createArchive } from '@/common/archive';
import { hashFile } from '@/common/media-assets';
import { environment } from '@/common/env.validation';
import { readTransferChunk } from '@/common/transfer-proof';
import { FileStorageService } from './file-storage.service';
import { ShelvesService } from './shelves.service';
import { ShelfAccessService, type ShelfAccessRequirement } from './shelf-access.service';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { assertValidShelfId, fileUri } from '@/common/shelf-path';
import type { Response } from 'express';
import { createStreamableFile } from '@/common/stream-file';
import { reserve } from '@/common/utils';
import { assertViewerVersion, signViewerToken, type ViewerUser } from '@/common/viewer-token';
import { SettingsService } from './settings.service';

function fileEntry(
  shelfId: string,
  uri: string,
  stats: fs.Stats,
  name = path.posix.basename(uri) || shelfId
): FileEntryResponse {
  return {
    name,
    uri,
    shelfId,
    size: stats.size,
    modificationTime: stats.mtime,
    isDirectory: stats.isDirectory(),
    type: fileExtensionLabel(name),
    mimeType: getFileMimeType(name),
  };
}

@Injectable()
export class FilesService {
  // A restore must never move a directory while a concurrent purge is removing its children.
  private readonly changingTrash = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly shelfService: ShelvesService,
    private readonly shelfAccess: ShelfAccessService,
    private readonly jwtService: JwtService,
    private readonly settingsService: SettingsService,
    private readonly usage: FileStorageService
  ) {}

  async storage(user: TokenPayload) {
    if (!this.usage.hasSnapshot()) return { shelves: null };
    return this.usage.cached(await this.shelfAccess.findAccessibleShelfIds(user));
  }

  async refreshStorage(user: TokenPayload) {
    return this.usage.refresh(await this.shelfAccess.findAccessibleShelfIds(user));
  }

  private async assertShelfAccess(shelfId: string, user: TokenPayload, required: ShelfAccessRequirement = 'read') {
    assertValidShelfId(shelfId);
    return this.shelfAccess.assert(user, shelfId, required);
  }

  async archive({ shelfId, source, items }: DownloadArchiveRequest, user: TokenPayload, signal: AbortSignal) {
    await this.assertShelfAccess(shelfId, user);
    if (source === 'files') return createArchive(shelfId, { paths: items }, signal);
    const originals = await this.galleryOriginals(shelfId, items);
    return createArchive(shelfId, { originals }, signal);
  }

  private async galleryOriginals(shelfId: string, items: string[]) {
    const ids = [...new Set(items)];
    const media = await this.prisma.media.findMany({
      where: { shelfId, deletedAt: null, id: { in: ids } },
      select: {
        path: true,
        files: {
          where: { available: true },
          select: { id: true, mediaId: true, path: true, originalName: true, size: true, hash: true, modifiedAt: true },
        },
      },
    });
    if (media.length !== ids.length) throw Err.BadRequest('api.photosPhotosMissing');
    return media.map((photo) => {
      const original = photo.files.find((file) => file.path === photo.path);
      if (!original) throw Err.BadRequest('api.photosPhotosMissing');
      return original;
    });
  }

  async archiveOriginals(
    { shelfId, items }: ArchiveSelectionRequest,
    user: TokenPayload
  ): Promise<GalleryArchiveEntry[]> {
    await this.assertShelfAccess(shelfId, user);
    const originals = await this.galleryOriginals(shelfId, items);
    return originals.map(({ mediaId, id, originalName, size, hash, modifiedAt }) => ({
      mediaId,
      fileId: id,
      name: originalName,
      size: Number(size),
      sha256: hash,
      modifiedAt,
    }));
  }

  // Recheck membership, Trash and the current main file on every read.
  async readArchiveChunk({ shelfId, mediaId, fileId, offset }: ReadGalleryChunkRequest, user: TokenPayload) {
    await this.assertShelfAccess(shelfId, user);
    const [file] = await this.galleryOriginals(shelfId, [mediaId]);
    if (!file || file.id !== fileId) throw Err.Conflict('api.file.sourceChanged');
    using scope = new FileScope(environment.storagePath);
    const { path: location, stats } = scope.storedFile(shelfId, file.path);
    if (BigInt(stats.size) !== file.size) throw Err.Conflict('api.file.sourceChanged');
    if (!stats.size && !offset) return new StreamableFile(Buffer.alloc(0));
    return await readTransferChunk(location, stats.size, offset);
  }

  private async readTarget(scope: FileScope, { shelfId, fileUri: requested, trashId }: FileLookupRequest) {
    const uri = fileUri(shelfId, requested);
    if (trashId === undefined) return { entry: scope.entry(shelfId, uri), uri };
    const record = await this.prisma.trashedFile.findUnique({
      where: { id: trashId, shelfId, originalPath: requested, isDirectory: false },
      select: { id: true },
    });
    if (!record) throw Err.NotFound('api.filesFileErrorNotFound');
    const entry = scope.entry(shelfId, record.id, true);
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    return { entry, uri };
  }

  private assertValidName(name: string) {
    if (!name.trim() || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw Err.BadRequest('api.filesInvalidPath');
    }
  }

  async createFile(
    dto: UploadFileRequest,
    file: Express.Multer.File | undefined,
    user: TokenPayload
  ): Promise<FileUploadResponse> {
    if (!file?.path) {
      throw Err.BadRequest('api.filesFileRequired');
    }

    // FilesUploadInterceptor disposes the staging directory on success, skip or failure.
    await this.assertShelfAccess(dto.shelfId, user, 'edit');
    const name = dto.name;
    this.assertValidName(name);

    const stats = await fs.promises.stat(file.path);
    const maxBytes = this.settingsService.getMaxUploadSize();
    if (stats.size > maxBytes) throw Err.FileTooLarge(maxBytes);

    const dir = fileUri(dto.shelfId, dto.newPath);
    fileUri(dto.shelfId, dir, name);
    using scope = new FileScope();
    const parent = scope.directory(dto.shelfId, dir, true);
    const target = childPath(parent.path, name);
    const existing = fs.lstatSync(target, { throwIfNoEntry: false });
    const skipped = Boolean(existing && dto.conflict === 'skip');
    let savedName = name;
    if (existing && dto.conflict === 'replace') {
      const previous = inspect(parent, name);
      if (previous.isDirectory()) throw Err.Conflict('api.filesUploadCannotReplaceFolder');
      fs.renameSync(file.path, target);
      this.usage.change(dto.shelfId, { count: 0, bytes: stats.size - previous.size });
    } else if (!skipped) {
      savedName = publish(file.path, parent, name, false, dto.conflict === 'rename');
      this.usage.change(dto.shelfId, { count: 1, bytes: stats.size });
    }

    const uri = path.posix.join(dir, savedName);
    return {
      message: skipped ? 'api.filesUploadSkipped' : 'api.filesCreateFileSuccess',
      filePath: uri,
      file: fileEntry(dto.shelfId, uri, scope.child(parent, savedName).stats),
      skipped,
    };
  }

  async checkUpload(dto: CheckFileRequest, user: TokenPayload): Promise<FileUploadCheckResponse> {
    await this.assertShelfAccess(dto.shelfId, user, 'edit');
    this.assertValidName(dto.name);
    fileUri(dto.shelfId, dto.newPath, dto.name);
    using scope = new FileScope();
    try {
      const parent = scope.directory(dto.shelfId, dto.newPath);
      const stats = inspect(parent, dto.name);
      for (let index = 1; ; index++) {
        const suggestedName = numberedFilename(dto.name, index, dto.isDirectory);
        if (!fs.lstatSync(childPath(parent.path, suggestedName), { throwIfNoEntry: false })) {
          return { collision: true, suggestedName, canReplace: !dto.isDirectory && stats.isFile() };
        }
      }
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      return { collision: false, suggestedName: dto.name, canReplace: true };
    }
  }

  async createFolder(dto: CreateEntryRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertShelfAccess(dto.shelfId, user, 'edit');
    this.assertValidName(dto.name);
    const folderDir = fileUri(dto.shelfId, dto.newPath, dto.name);
    using scope = new FileScope();
    scope.directory(dto.shelfId, folderDir, true);
    return { message: 'api.filesCreateFolderSuccess', folderDir };
  }

  async findAll(dto: FindAllFilesRequest, user: TokenPayload): Promise<FileEntryResponse[]> {
    const { sort = 'name', order = 1, skip = 0, take } = dto;
    const compare = fileComparator({ sort, order });
    const shelfIds = [...new Set(dto.items.map(({ shelfId }) => shelfId))];
    shelfIds.forEach(assertValidShelfId);
    await this.shelfAccess.assertMany(user, shelfIds);
    const files: FileEntryResponse[] = [];
    for (const { shelfId, path, skip: offset, take: folderLimit } of dto.items) {
      const start = offset ?? 0;
      const folder: FileEntryResponse[] = [];
      const directory = fileUri(shelfId, path ?? '');
      // A focused folder can disappear while open in the other pane.
      const required = dto.items.length === 1 && Boolean(directory);
      // No one folder can contribute more than skip + take rows to the merged page.
      const limit = start + Math.min(folderLimit ?? Infinity, take == null ? Infinity : skip + take);
      const entrySort = (sort === 'name' || sort === 'type') && Number.isFinite(limit) ? { sort, order } : undefined;
      const options = { required, entrySort, directoriesOnly: dto.directoriesOnly };
      for await (const { name, uri, stats } of listEntries(shelfId, directory, options)) {
        if (dto.directoriesOnly && !stats.isDirectory()) continue;
        const file = fileEntry(shelfId, uri, stats, name);
        file.version = listingVersion(stats);
        folder.push(file);
        if (entrySort && folder.length >= limit) break;
      }
      if (!entrySort && (start || folderLimit != null)) folder.sort(compare);
      const end = folderLimit == null ? folder.length : Math.min(folder.length, start + folderLimit);
      for (let i = start; i < end; i++) files.push(folder[i]);
    }
    return files.sort(compare).slice(skip, take == null ? undefined : skip + take);
  }

  async search(dto: SearchFilesRequest, user: TokenPayload, signal: AbortSignal): Promise<FileSearchResponse[]> {
    const query = dto.query.trim().toLocaleLowerCase();
    if (!query) {
      return [];
    }

    const limit = dto.limit ?? 50;
    const matches = (uri: string) => `/${uri}`.toLocaleLowerCase().includes(query);
    const shelfIds = await this.shelfAccess.findAccessibleShelfIds(user, 'read', dto.shelfIds);
    const results: FileSearchResponse[] = [];

    for (const shelfId of shelfIds) {
      const directories = [''];
      while (directories.length) {
        signal.throwIfAborted();
        for await (const { name, uri, stats } of listEntries(shelfId, directories.pop()!, {
          includeFile: matches,
          signal,
        })) {
          const isDirectory = stats.isDirectory();
          if (isDirectory) directories.push(uri);
          if (!matches(uri)) continue;
          results.push({ name, uri, isDirectory, shelfId, type: isDirectory ? '' : fileExtensionLabel(name) });
          if (results.length >= limit) return results;
        }
      }
    }

    return results;
  }

  async findFile(dto: FileLookupRequest, user: TokenPayload, withToken = false): Promise<FileViewerResponse> {
    await this.assertShelfAccess(dto.shelfId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    const file = fileEntry(dto.shelfId, uri, entry.stats);
    if (!withToken) return file;
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    const token = signViewerToken(this.jwtService, user, entry.stats, { ...dto, kind: 'file' });
    return { ...file, token };
  }

  async findInfo(dto: FileLookupRequest, user: TokenPayload): Promise<FileInfoResponse> {
    assertValidShelfId(dto.shelfId);
    const shelf = await this.shelfService.findFileInfoShelf(dto.shelfId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    return {
      ...fileEntry(dto.shelfId, uri, entry.stats),
      md5: entry.stats.isFile() ? await hashFile(entry.path, 'md5') : '',
      createdAt: entry.stats.birthtime,
      shelf,
    };
  }

  async download(dto: FileLookupRequest, user: ViewerUser, response: Response, range?: string) {
    await this.assertShelfAccess(dto.shelfId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    assertViewerVersion(user, entry.stats);
    return await createStreamableFile(entry.path, response, range, path.posix.basename(uri));
  }

  async transfer(
    dto: MoveOrCopyFileRequest,
    user: TokenPayload,
    action: TransferAction,
    record?: RecordPublication,
    version?: string
  ): Promise<FileTransferResponse> {
    const copy = action === 'copy';
    const { shelfId, destinationShelfId = shelfId, name } = dto;
    assertValidShelfId(shelfId);
    assertValidShelfId(destinationShelfId);
    await this.shelfAccess.assertTransfer(user, shelfId, destinationShelfId);
    const acrossShelves = shelfId !== destinationShelfId;
    // Standalone shelf transfers confirm Keep both up front. Mixed server
    // batches collect a choice for each collision, including local entries.
    const conflict = acrossShelves && !record ? 'rename' : dto.conflict;
    this.assertValidName(name);
    const uri = fileUri(shelfId, dto.fileUri);
    const destination = fileUri(destinationShelfId, dto.newPath);
    fileUri(destinationShelfId, destination, name);
    const relative = path.relative(uri, destination);
    if (!uri || (!acrossShelves && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw Err.BadRequest('api.filesInvalidPath');
    }

    using scope = new FileScope();
    const { dir, base } = path.posix.parse(uri);
    const parent = scope.directory(shelfId, dir);
    const source = childPath(parent.path, base);
    const stats = inspect(parent, base);
    if (version && listingVersion(stats) !== version) throw Err.Conflict('api.file.sourceChanged');
    const target = scope.directory(destinationShelfId, destination, true);
    const targetPath = childPath(target.path, name);
    const existing = fs.lstatSync(targetPath, { throwIfNoEntry: false });
    // Avoid staging an entire copy just to ask about a name. publish still
    // checks atomically if another writer wins the name after this lookup.
    if (existing && !conflict) throw Err.Conflict('api.filesUploadCollision');
    const replaced = existing && conflict === 'replace' ? inspect(target, name) : undefined;
    if (replaced) {
      if (!stats.isFile() || !replaced.isFile()) throw Err.Conflict('api.filesUploadCannotReplaceFolder');
      if (stats.dev === replaced.dev && stats.ino === replaced.ino) throw Err.BadRequest('api.filesInvalidPath');
    }
    await using cleanup = new AsyncDisposableStack();
    const delta = { count: 0, bytes: 0 };
    let copyTo: string | undefined;
    if (copy || acrossShelves) {
      {
        using check = new FileScope();
        const entry = check.child(parent, base);
        if (copy) {
          const uploads = scope.uploads();
          const staging = await fs.promises.mkdtemp(path.join(uploads.path, 'copy-'));
          cleanup.defer(() => purge(uploads, path.basename(staging)));
          copyTo = path.join(staging, 'item');
        }
        await prepareTransfer(entry, delta, { copyTo, acrossShelves });
        await this.shelfAccess.assertTransfer(user, shelfId, destinationShelfId);
      }

      // Release the source handle for Windows, then recheck the original paths
      // and publish without yielding. Linux allows renaming held directories.
      assertSameEntry(parent.stats, scope.directory(shelfId, dir).stats);
      assertSameEntry(stats, inspect(parent, base));
      assertSameEntry(target.stats, scope.directory(destinationShelfId, destination).stats);
    }

    let savedName: string;
    if (replaced) {
      const current = inspect(target, name);
      assertSameEntry(replaced, current);
      if (current.ctimeMs !== replaced.ctimeMs) throw Err.Conflict('api.commonConflict');
      fs.renameSync(copyTo ?? source, targetPath);
      savedName = name;
      delta.count--;
      delta.bytes -= replaced.size;
    } else {
      savedName = publish(copyTo ?? source, target, name, stats.isDirectory(), conflict === 'rename', record);
    }
    if (copy || replaced || acrossShelves) this.usage.change(destinationShelfId, delta);
    if (acrossShelves && !copy) this.usage.change(shelfId, { count: -delta.count, bytes: -delta.bytes });
    return {
      message: copy ? 'api.filesCopySuccess' : 'api.filesMoveSuccess',
      shelfId,
      fileUri: uri,
      destinationShelfId,
      filePath: path.posix.join(destination, savedName),
    };
  }

  async remove(
    dto: FilePathRequest,
    user: TokenPayload,
    verifiedMove?: { trashId: string; revision: string; digest: string; signal: AbortSignal }
  ): Promise<FileActionResponse> {
    await this.assertShelfAccess(dto.shelfId, user, 'edit');
    const originalPath = fileUri(dto.shelfId, dto.fileUri);
    if (!originalPath) throw Err.BadRequest('api.filesInvalidPath');
    const id = verifiedMove?.trashId ?? randomUUID();
    using _claim = reserve(this.changingTrash, id, 'api.commonConflict');
    using scope = new FileScope();
    const trash = scope.directory(dto.shelfId, '', true, true);
    if (verifiedMove) {
      const previous = await this.prisma.trashedFile.findUnique({ where: { id } });
      if (previous) {
        if (
          previous.shelfId !== dto.shelfId ||
          previous.originalPath !== originalPath ||
          previous.deletedBy !== user.sub
        )
          throw Err.Conflict('api.file.verificationFailed');
        // A lost reply must not send a replacement to Trash. A crash between
        // the database insert and rename leaves only a reservation to retry.
        if (fs.lstatSync(childPath(trash.path, id), { throwIfNoEntry: false }))
          return { message: 'api.filesRemoveSuccess' };
        await this.prisma.trashedFile.delete({ where: { id } });
      }
    }
    const { dir, base } = path.posix.parse(originalPath);
    const parent = scope.directory(dto.shelfId, dir);
    const stat = inspect(parent, base);
    {
      using check = new FileScope();
      if (verifiedMove) {
        // Keep the entire tree reserved through the final asynchronous work.
        // Close the Windows handle immediately before the exclusive rename.
        const entry = check.child(parent, base);
        if (stat.isDirectory()) reserveDirectoryForMove(entry);
        const current = await fileManifest(entry, verifiedMove.signal);
        if (current.revision !== verifiedMove.revision || current.digest !== verifiedMove.digest)
          throw Err.Conflict('api.file.sourceChanged');
        await this.assertShelfAccess(dto.shelfId, user, 'edit');
        verifiedMove.signal.throwIfAborted();
      }
      await this.prisma.trashedFile.create({
        data: {
          id,
          shelfId: dto.shelfId,
          originalPath,
          isDirectory: stat.isDirectory(),
          deletedBy: user.sub,
        },
      });
    }
    try {
      const current = inspect(parent, base);
      assertSameEntry(stat, current);
      if (verifiedMove) {
        verifiedMove.signal.throwIfAborted();
        assertSameEntry(parent.stats, scope.directory(dto.shelfId, dir).stats);
        if (fileVersion(current) !== fileVersion(stat)) throw Err.Conflict('api.file.sourceChanged');
      }
      if (!moveExclusive(childPath(parent.path, base), childPath(trash.path, id))) {
        throw Err.Conflict('api.commonConflict');
      }
    } catch (error) {
      await this.prisma.trashedFile.delete({ where: { id } });
      throw error;
    }
    if (stat.isFile()) {
      this.usage.change(dto.shelfId, { count: -1, bytes: -stat.size }, { count: 1, bytes: stat.size });
    } else if (stat.isDirectory()) this.usage.change(dto.shelfId);
    return { message: 'api.filesRemoveSuccess' };
  }

  async changeTrash(where: Prisma.TrashedFileWhereInput, restore: boolean) {
    let count = 0;
    let renamed = 0;
    for (;;) {
      const entries = await this.prisma.trashedFile.findMany({
        where,
        take: 100,
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      });
      if (!entries.length) return { count, renamed };
      for (const entry of entries) {
        const { id, shelfId, originalPath } = entry;
        using _claim = reserve(this.changingTrash, id, 'api.commonConflict');
        using scope = new FileScope();
        let stat: fs.Stats | undefined;
        try {
          const trash = scope.directory(shelfId, '', false, true);
          if (restore) {
            stat = inspect(trash, id);
            const { dir, base } = path.posix.parse(fileUri(shelfId, originalPath));
            const parent = scope.directory(shelfId, dir, true);
            if (publish(childPath(trash.path, id), parent, base, stat.isDirectory()) !== base) renamed++;
          } else {
            stat = fs.lstatSync(childPath(trash.path, id), { throwIfNoEntry: false });
            await purge(trash, id);
          }
        } catch (error) {
          // A failed folder purge can already have removed some children.
          if (!restore && stat?.isDirectory()) this.usage.change(shelfId);
          if (restore || !(error instanceof NotFoundException)) throw error;
        }
        if (stat?.isFile()) {
          this.usage.change(shelfId, restore ? { count: 1, bytes: stat.size } : undefined, {
            count: -1,
            bytes: -stat.size,
          });
        } else this.usage.change(shelfId);
        count += (await this.prisma.trashedFile.deleteMany({ where: { id } })).count;
      }
    }
  }
}
