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
  FileInfoResponse,
  FileUploadCheckResponse,
  FileUploadResponse,
  FileResponse,
  FindAllFilesRequest,
  FindFileRequest,
  MoveFileRequest,
  RemoveFileRequest,
  FileSearchResponse,
  SearchFilesRequest,
  UploadFileRequest,
  ViewerTokenResponse,
} from '@repo/shared/server';
import { JwtService } from '@nestjs/jwt';
import * as fs from 'fs';
import * as fsa from 'fs-extra';
import * as path from 'path';
import * as crypto from 'crypto';
import { type TokenPayload } from '@repo/shared/server';
import { GroupsService } from './groups.service';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';
import { Err } from '@/common/api-message';
import { assertValidGroupId, resolveGroupPath } from '@/common/group-path';
import { getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import { createStreamableFile } from '@/common/stream-file';
import { signViewerToken } from '@/common/viewer-token';
import { SettingsService } from './settings.service';

const extensionOf = (name: string) => path.extname(name).replace('.', '').toLocaleLowerCase();
const groupUri = (groupPath: string, filePath: string) => path.relative(groupPath, filePath).split(path.sep).join('/');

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
      throw Err.NotFound('api.files.fileErr.NotFound');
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
    const extension = path.extname(dto.name);
    const stem = extension ? dto.name.slice(0, -extension.length) : dto.name;
    let index = 0;
    while (true) {
      const name = index === 0 ? dto.name : `${stem} (${index})${extension}`;
      const candidate = resolveGroupPath(dto.groupId, dto.newPath, name);
      if (!fs.existsSync(candidate)) return name;
      index += 1;
    }
  }

  private assertValidUploadName(name: string) {
    if (!name.trim() || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw Err.BadRequest('api.files.invalidPath');
    }
  }

  private async toFileResponse(filePath: string, groupId: string, uri: string): Promise<FileResponse> {
    const stats = fs.statSync(filePath);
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
      throw Err.BadRequest('api.files.fileRequired');
    }

    try {
      await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
      const name = dto.name;
      this.assertValidUploadName(name);

      const stats = await fs.promises.stat(file.path);
      if (stats.size > this.settingsService.getMaxUploadSize()) {
        throw new PayloadTooLargeException('api.files.uploadTooLarge');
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
        throw Err.Conflict('api.files.uploadCollision');
      }
      if (existing && conflict === 'skip') {
        skipped = true;
      } else if (existing && conflict === 'replace') {
        if (existing?.isDirectory()) {
          throw Err.Conflict('api.files.uploadCannotReplaceFolder');
        }
        await fs.promises.rename(file.path, filePath);
      } else {
        let index = existing && conflict === 'rename' ? 1 : 0;
        while (true) {
          const candidateName =
            index === 0
              ? name
              : (() => {
                  const extension = path.extname(name);
                  const stem = extension ? name.slice(0, -extension.length) : name;
                  return `${stem} (${index})${extension}`;
                })();
          filePath = resolveGroupPath(dto.groupId, dto.newPath, candidateName);
          try {
            await fs.promises.copyFile(file.path, filePath, fs.constants.COPYFILE_EXCL);
            await fs.promises.rm(file.path);
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            if (conflict !== 'rename') throw Err.Conflict('api.files.uploadCollision');
            index += 1;
          }
        }
      }

      const uri = groupUri(groupPath, filePath);
      return {
        message: skipped ? 'api.files.uploadSkipped' : 'api.files.createFileSuccess',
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
    return { message: 'api.files.createFolderSuccess', folderDir: groupUri(groupPath, folderDir) };
  }

  async findAll(dto: FindAllFilesRequest, user: TokenPayload): Promise<FileResponse[]> {
    const files: FileResponse[] = [];

    for (const { groupId, path: itemPath, skip = 0, take } of dto.items ?? []) {
      const relativePath = itemPath || '';
      await this.assertGroupAccess(groupId, user);
      const groupPath = resolveGroupPath(groupId);
      const fileDir = resolveGroupPath(groupId, relativePath);
      if (!fs.existsSync(fileDir)) {
        continue;
      }

      const entries = io(() => fs.readdirSync(fileDir, { withFileTypes: true }));
      const safeEntries = entries.filter(
        (entry) => !entry.isSymbolicLink() || this.isSafeLink(groupId, groupPath, path.join(fileDir, entry.name))
      );

      for (const entry of safeEntries.slice(skip, typeof take === 'number' ? skip + take : undefined)) {
        const filePath = path.join(fileDir, entry.name);
        files.push(await this.toFileResponse(filePath, groupId, groupUri(groupPath, filePath)));
      }
    }

    return files;
  }

  async search(dto: SearchFilesRequest, user: TokenPayload): Promise<FileSearchResponse[]> {
    const query = dto.query.trim().toLocaleLowerCase();
    if (!query) {
      return [];
    }

    const limit = dto.limit ?? 50;
    const groups = await this.groupAccess.findAccessibleGroupIds(user);
    const results: FileSearchResponse[] = [];

    for (const group of groups) {
      if (results.length >= limit) {
        break;
      }

      const groupPath = resolveGroupPath(group.id);
      const directories = [groupPath];

      while (directories.length > 0 && results.length < limit) {
        const directoryPath = directories.pop()!;
        let directory: fs.Dir;

        try {
          resolveGroupPath(group.id, groupUri(groupPath, directoryPath));
          directory = fs.opendirSync(directoryPath);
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
              groupId: group.id,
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
      throw Err.NotFound('api.files.fileErr.NotFound');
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
    return { message: 'api.files.moveSuccess' };
  }

  async remove(dto: RemoveFileRequest, user: TokenPayload): Promise<FileActionResponse> {
    await this.assertGroupAccess(dto.groupId, user, GroupAccess.edit);
    const filePath = this.existingPath(dto.groupId, dto.fileUri);

    io(() => fsa.removeSync(filePath));
    return { message: 'api.files.removeSuccess' };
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
    return { message: 'api.files.copySuccess' };
  }
}
