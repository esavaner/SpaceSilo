import { Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { fileComparator, getFileExtension, getFileMimeType, numberedFilename } from '@repo/shared/common';
import {
  type ArchiveSelectionRequest,
  CopyFileRequest,
  CheckFileRequest,
  CreateFolderRequest,
  DownloadArchiveRequest,
  DownloadFileRequest,
  type FileActionResponse,
  type FileEntryResponse,
  type FileTransferResponse,
  type FileInfoResponse,
  type FileUploadCheckResponse,
  type FileUploadResponse,
  type FileResponse,
  FindAllFilesRequest,
  FindFileRequest,
  type GalleryArchiveEntry,
  MoveFileRequest,
  type ReadGalleryChunkRequest,
  RemoveFileRequest,
  type FileSearchResponse,
  SearchFilesRequest,
  type TokenPayload,
  UploadFileRequest,
  type ViewerTokenResponse,
} from '@repo/shared/server';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import {
  assertSameEntry,
  childPath,
  FileScope,
  moveExclusive,
  reserveDirectoryForMove,
  type FileEntry,
} from '@/common/file-scope';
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
import { hashFile, resolveStoredMediaPath } from '@/common/media-assets';
import { readTransferChunk } from '@/common/transfer-proof';
import { FileStorageService } from './file-storage.service';
import { GroupsService } from './groups.service';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { assertValidGroupId, fileUri } from '@/common/group-path';
import type { Response } from 'express';
import { createStreamableFile } from '@/common/stream-file';
import { signViewerToken } from '@/common/viewer-token';
import { SettingsService } from './settings.service';

const extensionOf = (name: string) => getFileExtension(name).slice(1);

@Injectable()
export class FilesService {
  // A restore must never move a directory while a concurrent purge is removing its children.
  private readonly changingTrash = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupService: GroupsService,
    private readonly groupAccess: GroupAccessService,
    private readonly jwtService: JwtService,
    private readonly settingsService: SettingsService,
    private readonly usage: FileStorageService
  ) {}

  async storage(user: TokenPayload) {
    if (!this.usage.hasSnapshot()) return { groups: null };
    return this.usage.cached(await this.groupAccess.findAccessibleGroupIds(user));
  }

  async refreshStorage(user: TokenPayload) {
    return this.usage.refresh(await this.groupAccess.findAccessibleGroupIds(user));
  }

  private async assertGroupAccess(
    groupId: string,
    user: TokenPayload,
    required: GroupAccessRequirement = GroupAccess.read
  ) {
    assertValidGroupId(groupId);
    return this.groupAccess.assert(user, groupId, required);
  }

  async archive({ groupId, source, items }: DownloadArchiveRequest, user: TokenPayload, signal: AbortSignal) {
    await this.assertGroupAccess(groupId, user);
    if (source === 'files') return createArchive(groupId, { paths: items }, signal);
    const originals = await this.galleryOriginals(groupId, items);
    return createArchive(groupId, { originals }, signal);
  }

  private async galleryOriginals(groupId: string, items: string[]) {
    const ids = [...new Set(items)];
    const media = await this.prisma.media.findMany({
      where: { groupId, deletedAt: null, id: { in: ids } },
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
    { groupId, items }: ArchiveSelectionRequest,
    user: TokenPayload
  ): Promise<GalleryArchiveEntry[]> {
    await this.assertGroupAccess(groupId, user);
    const originals = await this.galleryOriginals(groupId, items);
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
  async readArchiveChunk({ groupId, mediaId, fileId, offset }: ReadGalleryChunkRequest, user: TokenPayload) {
    await this.assertGroupAccess(groupId, user);
    const [file] = await this.galleryOriginals(groupId, [mediaId]);
    if (!file || file.id !== fileId) throw Err.Conflict('api.file.sourceChanged');
    const location = resolveStoredMediaPath(groupId, file.path);
    const stats = fs.lstatSync(location, { throwIfNoEntry: false });
    if (!stats?.isFile() || BigInt(stats.size) !== file.size) throw Err.Conflict('api.file.sourceChanged');
    if (!stats.size && !offset) return new StreamableFile(Buffer.alloc(0));
    return readTransferChunk(location, stats.size, offset);
  }

  private async readTarget(scope: FileScope, { groupId, fileUri: requested, trashId }: DownloadFileRequest) {
    const uri = fileUri(groupId, requested);
    if (trashId === undefined) return { entry: scope.entry(groupId, uri), uri };
    const record = await this.prisma.trashedFile.findUnique({
      where: { id: trashId, groupId, originalPath: requested, isDirectory: false },
      select: { id: true },
    });
    if (!record) throw Err.NotFound('api.filesFileErrorNotFound');
    const entry = scope.entry(groupId, record.id, true);
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    return { entry, uri };
  }

  private assertValidName(name: string) {
    if (!name.trim() || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw Err.BadRequest('api.filesInvalidPath');
    }
  }

  private async toFileResponse(
    { path: filePath, stats }: FileEntry,
    groupId: string,
    uri: string
  ): Promise<FileResponse> {
    const name = path.posix.basename(uri) || groupId;
    const md5 = stats.isFile() ? await hashFile(filePath, 'md5') : '';

    return {
      name,
      uri,
      size: stats.size,
      modificationTime: stats.mtime,
      isDirectory: stats.isDirectory(),
      type: extensionOf(name),
      md5,
      groupId,
      mimeType: getFileMimeType(name),
    };
  }

  async createFile(
    dto: UploadFileRequest,
    file: Express.Multer.File | undefined,
    user: TokenPayload
  ): Promise<FileUploadResponse> {
    if (!file?.path) {
      throw Err.BadRequest('api.filesFileRequired');
    }

    try {
      await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
      const name = dto.name;
      this.assertValidName(name);

      const stats = await fs.promises.stat(file.path);
      const maxBytes = this.settingsService.getMaxUploadSize();
      if (stats.size > maxBytes) throw Err.FileTooLarge(maxBytes);

      const dir = fileUri(dto.groupId, dto.newPath);
      fileUri(dto.groupId, dir, name);
      using scope = new FileScope();
      const parent = scope.directory(dto.groupId, dir, true);
      const target = childPath(parent.path, name);
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      const skipped = Boolean(existing && dto.conflict === 'skip');
      let savedName = name;
      if (existing && dto.conflict === 'replace') {
        const previous = inspect(parent, name);
        if (previous.isDirectory()) throw Err.Conflict('api.filesUploadCannotReplaceFolder');
        fs.renameSync(file.path, target);
        this.usage.change(dto.groupId, { count: 0, bytes: stats.size - previous.size });
      } else if (!skipped) {
        savedName = publish(file.path, parent, name, false, dto.conflict === 'rename');
        this.usage.change(dto.groupId, { count: 1, bytes: stats.size });
      }

      const uri = path.posix.join(dir, savedName);
      return {
        message: skipped ? 'api.filesUploadSkipped' : 'api.filesCreateFileSuccess',
        filePath: uri,
        file: await this.toFileResponse(scope.child(parent, savedName), dto.groupId, uri),
        skipped,
      };
    } finally {
      await fs.promises.rm(file.path, { force: true });
    }
  }

  async checkUpload(dto: CheckFileRequest, user: TokenPayload): Promise<FileUploadCheckResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    this.assertValidName(dto.name);
    fileUri(dto.groupId, dto.newPath, dto.name);
    using scope = new FileScope();
    try {
      const parent = scope.directory(dto.groupId, dto.newPath);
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

  async createFolder(dto: CreateFolderRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    this.assertValidName(dto.name);
    const folderDir = fileUri(dto.groupId, dto.newPath, dto.name);
    using scope = new FileScope();
    scope.directory(dto.groupId, folderDir, true);
    return { message: 'api.filesCreateFolderSuccess', folderDir };
  }

  async findAll(dto: FindAllFilesRequest, user: TokenPayload): Promise<FileEntryResponse[]> {
    const { sort = 'name', order = 1, skip = 0, take } = dto;
    const compare = fileComparator({ sort, order });
    const files: FileEntryResponse[] = [];
    for (const item of dto.items) {
      const { groupId } = item;
      await this.assertGroupAccess(groupId, user);
      const folder: FileEntryResponse[] = [];
      const directory = fileUri(groupId, item.path ?? '');
      // A focused folder can disappear while open in the other pane.
      const required = dto.items.length === 1 && Boolean(directory);
      for await (const { name, uri, stats } of listEntries(groupId, directory, { required })) {
        if (dto.directoriesOnly && !stats.isDirectory()) continue;
        folder.push({
          name,
          groupId,
          uri,
          isDirectory: stats.isDirectory(),
          type: extensionOf(name),
          size: stats.size,
          modificationTime: stats.mtime,
          version: listingVersion(stats),
          mimeType: getFileMimeType(name),
        });
      }
      const start = item.skip ?? 0;
      if (start || item.take != null) folder.sort(compare);
      const end = item.take == null ? folder.length : Math.min(start + item.take, folder.length);
      for (let i = start; i < end; i++) files.push(folder[i]);
    }
    return files.sort(compare).slice(skip, take == null ? undefined : skip + take);
  }

  async search(dto: SearchFilesRequest, user: TokenPayload): Promise<FileSearchResponse[]> {
    const query = dto.query.trim().toLocaleLowerCase();
    if (!query) {
      return [];
    }

    const limit = dto.limit ?? 50;
    const accessible = await this.groupAccess.findAccessibleGroupIds(user);
    const requested = dto.groupIds && new Set(dto.groupIds);
    const groupIds = requested ? accessible.filter((id) => requested.has(id)) : accessible;
    const results: FileSearchResponse[] = [];

    for (const groupId of groupIds) {
      if (results.length >= limit) {
        break;
      }

      const directories = [''];
      while (directories.length && results.length < limit) {
        for await (const { name, uri, stats: entry } of listEntries(groupId, directories.pop()!)) {
          if (results.length >= limit) break;
          if (`/${uri}`.toLocaleLowerCase().includes(query)) {
            results.push({
              name,
              uri,
              isDirectory: entry.isDirectory(),
              groupId,
              type: entry.isDirectory() ? '' : extensionOf(name),
            });
          }

          if (entry.isDirectory()) {
            directories.push(uri);
          }
        }
      }
    }

    return results;
  }

  async findFile(dto: FindFileRequest, user: TokenPayload): Promise<FileResponse> {
    await this.assertGroupAccess(dto.groupId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    return await this.toFileResponse(entry, dto.groupId, uri);
  }

  async findInfo(dto: FindFileRequest, user: TokenPayload): Promise<FileInfoResponse> {
    assertValidGroupId(dto.groupId);
    const group = await this.groupService.findFileInfoGroup(dto.groupId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    return {
      ...(await this.toFileResponse(entry, dto.groupId, uri)),
      createdAt: entry.stats.birthtime,
      group,
    };
  }

  async download(dto: DownloadFileRequest, user: TokenPayload, response: Response, range?: string) {
    await this.assertGroupAccess(dto.groupId, user);
    using scope = new FileScope();
    const { entry, uri } = await this.readTarget(scope, dto);
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    if (dto.trashId) response.setHeader('Cache-Control', 'private, no-store');
    const handle = await fs.promises.open(entry.path, 'r');
    try {
      return createStreamableFile(handle, response, range, path.posix.basename(uri));
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async createViewerToken(dto: DownloadFileRequest, user: TokenPayload): Promise<ViewerTokenResponse> {
    await this.assertGroupAccess(dto.groupId, user);
    using scope = new FileScope();
    const { entry } = await this.readTarget(scope, dto);
    if (!entry.stats.isFile()) throw Err.NotFound('api.filesFileErrorNotFound');
    return {
      token: signViewerToken(this.jwtService, user, {
        kind: 'file',
        groupId: dto.groupId,
        fileUri: dto.fileUri,
        trashId: dto.trashId,
      }),
    };
  }

  move(dto: MoveFileRequest, user: TokenPayload) {
    return this.transfer(dto, user, false);
  }

  copy(dto: CopyFileRequest, user: TokenPayload) {
    return this.transfer(dto, user, true);
  }

  async transfer(
    dto: MoveFileRequest,
    user: TokenPayload,
    copy: boolean,
    record?: RecordPublication,
    version?: string
  ): Promise<FileTransferResponse> {
    const { groupId, destinationGroupId = groupId, name } = dto;
    assertValidGroupId(groupId);
    assertValidGroupId(destinationGroupId);
    await this.groupAccess.assertTransfer(user, groupId, destinationGroupId);
    const acrossGroups = groupId !== destinationGroupId;
    // Standalone group transfers confirm Keep both up front. Mixed server
    // batches collect a choice for each collision, including local entries.
    const conflict = acrossGroups && !record ? 'rename' : dto.conflict;
    this.assertValidName(name);
    const uri = fileUri(groupId, dto.fileUri);
    const destination = fileUri(destinationGroupId, dto.newPath);
    fileUri(destinationGroupId, destination, name);
    const relative = path.relative(uri, destination);
    if (!uri || (!acrossGroups && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw Err.BadRequest('api.filesInvalidPath');
    }

    using scope = new FileScope();
    const { dir, base } = path.posix.parse(uri);
    const parent = scope.directory(groupId, dir);
    const source = childPath(parent.path, base);
    const stats = inspect(parent, base);
    if (version && listingVersion(stats) !== version) throw Err.Conflict('api.file.sourceChanged');
    const target = scope.directory(destinationGroupId, destination, true);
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
    if (copy || acrossGroups) {
      {
        using check = new FileScope();
        const entry = check.child(parent, base);
        if (copy) {
          const uploads = scope.uploads();
          const staging = await fs.promises.mkdtemp(path.join(uploads.path, 'copy-'));
          cleanup.defer(() => purge(uploads, path.basename(staging)));
          copyTo = path.join(staging, 'item');
        }
        await prepareTransfer(entry, delta, { copyTo, acrossGroups });
        await this.groupAccess.assertTransfer(user, groupId, destinationGroupId);
      }

      // Release the source handle for Windows, then recheck the original paths
      // and publish without yielding. Linux allows renaming held directories.
      assertSameEntry(parent.stats, scope.directory(groupId, dir).stats);
      assertSameEntry(stats, inspect(parent, base));
      assertSameEntry(target.stats, scope.directory(destinationGroupId, destination).stats);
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
    if (copy || replaced || acrossGroups) this.usage.change(destinationGroupId, delta);
    if (acrossGroups && !copy) this.usage.change(groupId, { count: -delta.count, bytes: -delta.bytes });
    return {
      message: copy ? 'api.filesCopySuccess' : 'api.filesMoveSuccess',
      groupId,
      fileUri: uri,
      destinationGroupId,
      filePath: path.posix.join(destination, savedName),
    };
  }

  async remove(
    dto: RemoveFileRequest,
    user: TokenPayload,
    verifiedMove?: { trashId: string; revision: string; digest: string; signal: AbortSignal }
  ): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const originalPath = fileUri(dto.groupId, dto.fileUri);
    if (!originalPath) throw Err.BadRequest('api.filesInvalidPath');
    const id = verifiedMove?.trashId ?? randomUUID();
    if (this.changingTrash.has(id)) throw Err.Conflict('api.commonConflict');
    this.changingTrash.add(id);
    try {
      using scope = new FileScope();
      const trash = scope.directory(dto.groupId, '', true, true);
      if (verifiedMove) {
        const previous = await this.prisma.trashedFile.findUnique({ where: { id } });
        if (previous) {
          if (
            previous.groupId !== dto.groupId ||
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
      const parent = scope.directory(dto.groupId, dir);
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
          await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
          verifiedMove.signal.throwIfAborted();
        }
        await this.prisma.trashedFile.create({
          data: {
            id,
            groupId: dto.groupId,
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
          assertSameEntry(parent.stats, scope.directory(dto.groupId, dir).stats);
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
        this.usage.change(dto.groupId, { count: -1, bytes: -stat.size }, { count: 1, bytes: stat.size });
      } else if (stat.isDirectory()) this.usage.change(dto.groupId);
      return { message: 'api.filesRemoveSuccess' };
    } finally {
      this.changingTrash.delete(id);
    }
  }

  async changeTrash(groupIds: string[], ids: string[] | 'all', restore: boolean, cutoff: Date) {
    const where = { deletedAt: { lte: cutoff }, groupId: { in: groupIds }, ...(ids !== 'all' && { id: { in: ids } }) };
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
        const { id, groupId, originalPath } = entry;
        if (this.changingTrash.has(id)) throw Err.Conflict('api.commonConflict');
        this.changingTrash.add(id);
        try {
          using scope = new FileScope();
          let stat: fs.Stats | undefined;
          try {
            const trash = scope.directory(groupId, '', false, true);
            if (restore) {
              stat = inspect(trash, id);
              const { dir, base } = path.posix.parse(fileUri(groupId, originalPath));
              const parent = scope.directory(groupId, dir, true);
              if (publish(childPath(trash.path, id), parent, base, stat.isDirectory()) !== base) renamed++;
            } else {
              stat = fs.lstatSync(childPath(trash.path, id), { throwIfNoEntry: false });
              await purge(trash, id);
            }
          } catch (error) {
            // A failed folder purge can already have removed some children.
            if (!restore && stat?.isDirectory()) this.usage.change(groupId);
            if (restore || !(error instanceof NotFoundException)) throw error;
          }
          if (stat?.isFile()) {
            this.usage.change(groupId, restore ? { count: 1, bytes: stat.size } : undefined, {
              count: -1,
              bytes: -stat.size,
            });
          } else this.usage.change(groupId);
          count += (await this.prisma.trashedFile.deleteMany({ where: { id } })).count;
        } finally {
          this.changingTrash.delete(id);
        }
      }
    }
  }
}
