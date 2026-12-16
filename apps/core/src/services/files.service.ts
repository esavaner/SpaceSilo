import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import {
  CopyFileRequest,
  CreateFileRequest,
  CreateFolderRequest,
  DownloadArchiveRequest,
  DownloadFileRequest,
  FileActionResponse,
  fileComparator,
  FileEntryResponse,
  FileInfoResponse,
  FileUploadCheckResponse,
  FileUploadResponse,
  FileResponse,
  FindAllFilesRequest,
  FindFileRequest,
  getFileExtension,
  getFileMimeType,
  MoveFileRequest,
  RemoveFileRequest,
  FileSearchResponse,
  SearchFilesRequest,
  type TokenPayload,
  UploadFileRequest,
  ViewerTokenResponse,
} from '@repo/shared/server';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as fsa from 'fs-extra';
import * as path from 'path';
import { createArchive } from '@/common/archive';
import { hashFile } from '@/common/media-assets';
import { FileStorageService } from './file-storage.service';
import { GroupsService } from './groups.service';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { assertValidGroupId, resolveFileTrashPath, resolveGroupPath, resolveGroupPathAsync } from '@/common/group-path';
import type { Response } from 'express';
import { createStreamableFile } from '@/common/stream-file';
import { signViewerToken } from '@/common/viewer-token';
import { numberedFilename } from '@/common/utils';
import { SettingsService } from './settings.service';

const extensionOf = (name: string) => getFileExtension(name).slice(1);
const groupUri = (groupPath: string, filePath: string) => path.relative(groupPath, filePath).split(path.sep).join('/');

type ListingEntry = Omit<FileEntryResponse, 'modificationTime'> & { filePath: string; modificationTime?: Date };

// Name and type sorts only need metadata for the final page. Size and date
// need it before sorting, so keep the number of outstanding stat calls bounded.
async function loadMetadata(entries: ListingEntry[]) {
  const batchSize = 32;
  for (let i = 0; i < entries.length; i += batchSize) {
    await Promise.all(
      entries.slice(i, i + batchSize).map(async (entry) => {
        if (entry.modificationTime) return;
        const stats = await fs.promises.stat(entry.filePath);
        entry.size = stats.size;
        entry.modificationTime = stats.mtime;
        entry.isDirectory = stats.isDirectory();
      })
    );
  }
}

const io = <T>(action: () => T): T => {
  try {
    return action();
  } catch (error) {
    throw new InternalServerErrorException(error);
  }
};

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

  private isSafeLink(groupId: string, groupPath: string, filePath: string) {
    try {
      resolveGroupPath(groupId, groupUri(groupPath, filePath));
      return true;
    } catch (error) {
      if (error instanceof BadRequestException) return false;
      throw error;
    }
  }

  private existingPath(groupId: string, fileUri: string) {
    const filePath = resolveGroupPath(groupId, fileUri);
    if (!fs.existsSync(filePath)) {
      throw Err.NotFound('api.filesFileErrorNotFound');
    }

    return filePath;
  }

  async archive({ groupId, source, items }: DownloadArchiveRequest, user: TokenPayload, signal: AbortSignal) {
    await this.assertGroupAccess(groupId, user);
    if (source === 'files') return createArchive(groupId, { paths: items }, signal);

    const ids = [...new Set(items)];
    const media = await this.prisma.media.findMany({
      where: { groupId, deletedAt: null, id: { in: ids } },
      select: { path: true, files: { where: { available: true }, select: { path: true, originalName: true } } },
    });
    if (media.length !== ids.length) throw Err.BadRequest('api.photosPhotosMissing');
    const originals = media.map((photo) => {
      const original = photo.files.find((file) => file.path === photo.path);
      if (!original) throw Err.BadRequest('api.photosPhotosMissing');
      return original;
    });
    return createArchive(groupId, { originals }, signal);
  }

  private async readTarget({ groupId, fileUri, trashId }: DownloadFileRequest) {
    if (trashId === undefined) {
      const filePath = this.existingPath(groupId, fileUri);
      return { filePath, uri: groupUri(resolveGroupPath(groupId), filePath) };
    }
    const entry = await this.prisma.trashedFile.findUnique({
      where: { id: trashId, groupId, originalPath: fileUri, isDirectory: false },
      select: { id: true, originalPath: true },
    });
    if (!entry) throw Err.NotFound('api.filesFileErrorNotFound');
    const filePath = path.join(resolveFileTrashPath(groupId), entry.id);
    // A symlink moved out of the group could point elsewhere from its new directory.
    if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) {
      throw Err.NotFound('api.filesFileErrorNotFound');
    }
    return { filePath, uri: entry.originalPath };
  }

  // Copy and move never overwrite: a taken target name gets a `_copy` suffix.
  private transferPaths(dto: MoveFileRequest) {
    let target = resolveGroupPath(dto.groupId, dto.newPath, dto.name);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);
    let name = dto.name;
    while (filePath === target || fs.existsSync(target)) {
      name += '_copy';
      target = resolveGroupPath(dto.groupId, dto.newPath, name);
    }
    return { filePath, target };
  }

  private availableUploadName(dto: CreateFileRequest) {
    for (let index = 0; ; index += 1) {
      const name = numberedFilename(dto.name, index);
      const candidate = resolveGroupPath(dto.groupId, dto.newPath, name);
      if (!fs.existsSync(candidate)) return name;
    }
  }

  private assertValidUploadName(name: string) {
    if (!name.trim() || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw Err.BadRequest('api.filesInvalidPath');
    }
  }

  private async toFileResponse(filePath: string, groupId: string, uri: string): Promise<FileResponse> {
    const stats = await fs.promises.stat(filePath);
    const name = path.posix.basename(uri) || path.basename(filePath);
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
      this.assertValidUploadName(name);

      const stats = await fs.promises.stat(file.path);
      const maxBytes = this.settingsService.getMaxUploadSize();
      if (stats.size > maxBytes) throw Err.FileTooLarge(maxBytes);

      const groupPath = resolveGroupPath(dto.groupId);
      const targetDirectory = resolveGroupPath(dto.groupId, dto.newPath);
      await fs.promises.mkdir(targetDirectory, { recursive: true });
      const requestedPath = resolveGroupPath(dto.groupId, dto.newPath, name);
      const conflict = dto.conflict;
      const existing = fs.lstatSync(requestedPath, { throwIfNoEntry: false });
      let filePath = requestedPath;
      let skipped = false;

      if (existing && !conflict) {
        throw Err.Conflict('api.filesUploadCollision');
      }
      if (existing && conflict === 'skip') {
        skipped = true;
      } else if (existing && conflict === 'replace') {
        if (existing.isDirectory()) {
          throw Err.Conflict('api.filesUploadCannotReplaceFolder');
        }
        await fs.promises.rename(file.path, filePath);
        this.usage.change(
          dto.groupId,
          existing.isFile() ? { count: 0, bytes: stats.size - existing.size } : { count: 1, bytes: stats.size }
        );
      } else {
        for (let index = existing && conflict === 'rename' ? 1 : 0; ; index += 1) {
          filePath = resolveGroupPath(dto.groupId, dto.newPath, numberedFilename(name, index));
          try {
            await fs.promises.copyFile(file.path, filePath, fs.constants.COPYFILE_EXCL);
            this.usage.change(dto.groupId, { count: 1, bytes: stats.size });
            await fs.promises.rm(file.path);
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            if (conflict !== 'rename') throw Err.Conflict('api.filesUploadCollision');
          }
        }
      }

      const uri = groupUri(groupPath, filePath);
      return {
        message: skipped ? 'api.filesUploadSkipped' : 'api.filesCreateFileSuccess',
        filePath: uri,
        file: await this.toFileResponse(filePath, dto.groupId, uri),
        skipped,
      };
    } finally {
      await fs.promises.rm(file.path, { force: true });
    }
  }

  async checkUpload(dto: CreateFileRequest, user: TokenPayload): Promise<FileUploadCheckResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    this.assertValidUploadName(dto.name);
    const requestedPath = resolveGroupPath(dto.groupId, dto.newPath, dto.name);
    const stats = fs.lstatSync(requestedPath, { throwIfNoEntry: false });
    return {
      collision: Boolean(stats),
      suggestedName: stats ? this.availableUploadName(dto) : dto.name,
      canReplace: !stats?.isDirectory(),
    };
  }

  async createFolder(dto: CreateFolderRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const groupPath = resolveGroupPath(dto.groupId);
    const folderDir = resolveGroupPath(dto.groupId, dto.newPath, dto.name);
    fs.mkdirSync(folderDir, { recursive: true });
    return { message: 'api.filesCreateFolderSuccess', folderDir: groupUri(groupPath, folderDir) };
  }

  async findAll(dto: FindAllFilesRequest, user: TokenPayload): Promise<FileEntryResponse[]> {
    const { sort = 'name', order = 1, skip = 0, take } = dto;
    const compare = fileComparator({ sort, order });
    const files: ListingEntry[] = [];

    for (const item of dto.items) {
      const { groupId } = item;
      await this.assertGroupAccess(groupId, user);
      const groupPath = await resolveGroupPathAsync(groupId);
      const fileDir = item.path ? await resolveGroupPathAsync(groupId, item.path) : groupPath;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(fileDir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }

      const folder: ListingEntry[] = [];
      for (const entry of entries) {
        const filePath = path.join(fileDir, entry.name);
        const file = {
          filePath,
          groupId,
          name: entry.name,
          uri: groupUri(groupPath, filePath),
          isDirectory: entry.isDirectory(),
          type: extensionOf(entry.name),
        };
        if (entry.isSymbolicLink()) {
          try {
            await resolveGroupPathAsync(groupId, file.uri);
            await loadMetadata([file]);
          } catch (error) {
            if (error instanceof BadRequestException) continue;
            throw error;
          }
        }
        if (!dto.directoriesOnly || file.isDirectory) folder.push(file);
      }
      if (sort === 'date' || sort === 'size') await loadMetadata(folder);
      const start = item.skip ?? 0;
      if (start || item.take != null) folder.sort(compare);
      const end = item.take == null ? folder.length : Math.min(start + item.take, folder.length);
      for (let i = start; i < end; i++) files.push(folder[i]);
    }

    const page = files.sort(compare).slice(skip, take == null ? undefined : skip + take);
    await loadMetadata(page);
    return page.map(({ filePath, modificationTime, ...entry }) => ({
      ...entry,
      modificationTime: modificationTime!,
      mimeType: getFileMimeType(filePath),
    }));
  }

  async search(dto: SearchFilesRequest, user: TokenPayload): Promise<FileSearchResponse[]> {
    const query = dto.query.trim().toLocaleLowerCase();
    if (!query) {
      return [];
    }

    const limit = dto.limit ?? 50;
    const groupIds = await this.groupAccess.findAccessibleGroupIds(user);
    const results: FileSearchResponse[] = [];

    for (const groupId of groupIds) {
      if (results.length >= limit) {
        break;
      }

      const groupPath = await resolveGroupPathAsync(groupId);
      const directories = [groupPath];

      while (directories.length > 0 && results.length < limit) {
        const directoryPath = directories.pop()!;
        let directory: fs.Dir;

        try {
          await resolveGroupPathAsync(groupId, groupUri(groupPath, directoryPath));
          directory = await fs.promises.opendir(directoryPath);
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
          throw error;
        }

        for await (const entry of directory) {
          if (results.length >= limit) {
            break;
          }

          if (entry.isSymbolicLink()) {
            continue;
          }

          const filePath = path.join(directoryPath, entry.name);
          const uri = groupUri(groupPath, filePath);

          if (`/${uri}`.toLocaleLowerCase().includes(query)) {
            results.push({
              name: entry.name,
              uri,
              isDirectory: entry.isDirectory(),
              groupId,
              type: entry.isDirectory() ? '' : extensionOf(entry.name),
            });
          }

          if (entry.isDirectory()) {
            directories.push(filePath);
          }
        }
      }
    }

    return results;
  }

  async findFile(dto: FindFileRequest, user: TokenPayload): Promise<FileResponse> {
    await this.assertGroupAccess(dto.groupId, user);
    const { filePath, uri } = await this.readTarget(dto);
    return this.toFileResponse(filePath, dto.groupId, uri);
  }

  async findInfo(dto: FindFileRequest, user: TokenPayload): Promise<FileInfoResponse> {
    assertValidGroupId(dto.groupId);
    const group = await this.groupService.findFileInfoGroup(dto.groupId, user);
    const { filePath, uri } = await this.readTarget(dto);

    return {
      ...(await this.toFileResponse(filePath, dto.groupId, uri)),
      createdAt: fs.statSync(filePath).birthtime,
      group,
    };
  }

  async download(dto: DownloadFileRequest, user: TokenPayload, response: Response, range?: string) {
    await this.assertGroupAccess(dto.groupId, user);
    const { filePath, uri } = await this.readTarget(dto);
    if (dto.trashId) response.setHeader('Cache-Control', 'private, no-store');
    return createStreamableFile(filePath, response, range, path.posix.basename(uri));
  }

  async createViewerToken(dto: DownloadFileRequest, user: TokenPayload): Promise<ViewerTokenResponse> {
    await this.assertGroupAccess(dto.groupId, user);
    const { filePath } = await this.readTarget(dto);
    if (!fs.statSync(filePath).isFile()) {
      throw Err.NotFound('api.filesFileErrorNotFound');
    }
    return {
      token: signViewerToken(this.jwtService, user, {
        kind: 'file',
        groupId: dto.groupId,
        fileUri: dto.fileUri,
        trashId: dto.trashId,
      }),
    };
  }

  async move(dto: MoveFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const { filePath, target } = this.transferPaths(dto);

    io(() => fsa.moveSync(filePath, target));
    return { message: 'api.filesMoveSuccess' };
  }

  async remove(dto: RemoveFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);

    const originalPath = groupUri(resolveGroupPath(dto.groupId), filePath);
    if (!originalPath) throw Err.BadRequest('api.filesInvalidPath');
    const directory = resolveFileTrashPath(dto.groupId);
    fs.mkdirSync(directory, { recursive: true });
    const id = randomUUID();
    const stat = fs.lstatSync(filePath);
    this.changingTrash.add(id);
    try {
      await this.prisma.trashedFile.create({
        data: {
          id,
          groupId: dto.groupId,
          originalPath,
          isDirectory: stat.isDirectory(),
          deletedBy: user.sub,
        },
      });
      try {
        fs.renameSync(resolveGroupPath(dto.groupId, originalPath), path.join(directory, id));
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
          const source = path.join(resolveFileTrashPath(groupId), id);
          let stat: fs.Stats | undefined;
          if (!entry.isDirectory && this.usage.hasSnapshot(groupId)) {
            try {
              stat = await fs.promises.lstat(source);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
          }
          if (restore) {
            const { dir, base } = path.posix.parse(originalPath);
            fs.mkdirSync(resolveGroupPath(groupId, dir), { recursive: true });
            for (let index = 0; ; index++) {
              const target = resolveGroupPath(groupId, dir, numberedFilename(base, index));
              if (fs.lstatSync(target, { throwIfNoEntry: false })) continue;
              fs.renameSync(source, target);
              if (index) renamed++;
              break;
            }
          } else {
            await fs.promises.rm(source, { recursive: true, force: true });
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

  async copy(dto: CopyFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const groupPath = resolveGroupPath(dto.groupId);
    const { filePath, target } = this.transferPaths(dto);

    const copied = { count: 0, bytes: 0 };
    io(() =>
      fsa.copySync(filePath, target, {
        filter: (source) => {
          const stat = fs.lstatSync(source);
          if (stat.isFile()) {
            copied.count++;
            copied.bytes += stat.size;
          }
          return !stat.isSymbolicLink() || this.isSafeLink(dto.groupId, groupPath, source);
        },
      })
    );
    this.usage.change(dto.groupId, copied);
    return { message: 'api.filesCopySuccess' };
  }
}
