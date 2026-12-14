import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  CopyFileRequest,
  CreateFileRequest,
  CreateFolderRequest,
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
import * as fs from 'fs';
import * as fsa from 'fs-extra';
import * as path from 'path';
import * as crypto from 'crypto';
import { GroupsService } from './groups.service';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { Err } from '@/common/api-message';
import { assertValidGroupId, resolveGroupPath, resolveGroupPathAsync } from '@/common/group-path';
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
  constructor(
    private readonly groupService: GroupsService,
    private readonly groupAccess: GroupAccessService,
    private readonly jwtService: JwtService,
    private readonly settingsService: SettingsService
  ) {}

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

  // Copy and move never overwrite: a taken target name gets a `_copy` suffix.
  private freeTargetPath(dto: { groupId: string; newPath: string; name: string }, filePath: string, target: string) {
    let name = dto.name;
    while (filePath === target || fs.existsSync(target)) {
      name += '_copy';
      target = resolveGroupPath(dto.groupId, dto.newPath, name);
    }
    return target;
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
    const md5 = stats.isFile()
      ? await new Promise<string>((resolve, reject) => {
          const hash = crypto.createHash('md5');
          const stream = fs.createReadStream(filePath);
          stream.on('data', (chunk) => hash.update(chunk));
          stream.on('end', () => resolve(hash.digest('hex')));
          stream.on('error', reject);
        })
      : '';

    return {
      name: path.basename(filePath),
      uri,
      size: stats.size,
      modificationTime: stats.mtime,
      isDirectory: stats.isDirectory(),
      type: extensionOf(filePath),
      md5,
      groupId,
      mimeType: getFileMimeType(filePath),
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
      if (stats.size > this.settingsService.getMaxUploadSize()) {
        throw new PayloadTooLargeException('api.filesUploadTooLarge');
      }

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
        if (existing?.isDirectory()) {
          throw Err.Conflict('api.filesUploadCannotReplaceFolder');
        }
        await fs.promises.rename(file.path, filePath);
      } else {
        for (let index = existing && conflict === 'rename' ? 1 : 0; ; index += 1) {
          filePath = resolveGroupPath(dto.groupId, dto.newPath, numberedFilename(name, index));
          try {
            await fs.promises.copyFile(file.path, filePath, fs.constants.COPYFILE_EXCL);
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
    const filePath = this.existingPath(dto.groupId, dto.fileUri);
    return await this.toFileResponse(filePath, dto.groupId, groupUri(resolveGroupPath(dto.groupId), filePath));
  }

  async findInfo(dto: FindFileRequest, user: TokenPayload): Promise<FileInfoResponse> {
    assertValidGroupId(dto.groupId);
    const group = await this.groupService.findFileInfoGroup(dto.groupId, user);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);

    return {
      ...(await this.toFileResponse(filePath, dto.groupId, groupUri(resolveGroupPath(dto.groupId), filePath))),
      createdAt: fs.statSync(filePath).birthtime,
      group,
    };
  }

  async download(dto: DownloadFileRequest, user: TokenPayload, response: Response, range?: string) {
    await this.assertGroupAccess(dto.groupId, user);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);

    return createStreamableFile(filePath, response, range);
  }

  async createViewerToken(dto: DownloadFileRequest, user: TokenPayload): Promise<ViewerTokenResponse> {
    await this.assertGroupAccess(dto.groupId, user);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);
    if (!fs.statSync(filePath).isFile()) {
      throw Err.NotFound('api.filesFileErrorNotFound');
    }
    return {
      token: signViewerToken(this.jwtService, user, {
        kind: 'file',
        groupId: dto.groupId,
        fileUri: dto.fileUri,
      }),
    };
  }

  async move(dto: MoveFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const target = resolveGroupPath(dto.groupId, dto.newPath, dto.name);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);
    const freeTarget = this.freeTargetPath(dto, filePath, target);

    io(() => fsa.moveSync(filePath, freeTarget)); // @TODO not sure if this is the best way to rename folders
    return { message: 'api.filesMoveSuccess' };
  }

  async remove(dto: RemoveFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);

    io(() => fsa.removeSync(filePath));
    return { message: 'api.filesRemoveSuccess' };
  }

  async copy(dto: CopyFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const groupPath = resolveGroupPath(dto.groupId);
    const target = resolveGroupPath(dto.groupId, dto.newPath, dto.name);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);
    const freeTarget = this.freeTargetPath(dto, filePath, target);

    io(() =>
      fsa.copySync(filePath, freeTarget, {
        filter: (source) => !fs.lstatSync(source).isSymbolicLink() || this.isSafeLink(dto.groupId, groupPath, source),
      })
    );
    return { message: 'api.filesCopySuccess' };
  }
}
