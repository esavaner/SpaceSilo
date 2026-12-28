import {
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { mkdtempDisposableSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { lastValueFrom, of } from 'rxjs';
import { SettingsService } from '@/services/settings.service';
import { Err } from './api-message';
import { environment } from './env.validation';
import { FileScope } from './file-scope';
import { formatErrorCode } from './utils';

async function receiveUpload(
  context: ExecutionContext,
  next: CallHandler,
  dest: string,
  fileSize: number,
  fieldSize?: number
) {
  const Interceptor = FileInterceptor('file', { dest, limits: { fileSize, fieldSize, files: 1, fields: 4 } });
  const result = await new Interceptor().intercept(context, next);
  // Keep the staging directory alive through validation and the controller, including failures.
  return of(await lastValueFrom(result));
}

@Injectable()
export class FilesUploadInterceptor implements NestInterceptor {
  constructor(private readonly settings: SettingsService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    using scope = new FileScope();
    using staging = mkdtempDisposableSync(join(scope.uploads().path, 'upload-'));
    const maxBytes = this.settings.getSettings().maxUploadSize;
    try {
      return await receiveUpload(context, next, staging.path, maxBytes, 16 * 1024);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw Err.FileTooLarge(maxBytes);
      throw error;
    }
  }
}

@Injectable()
export class GalleryUploadInterceptor implements NestInterceptor, OnApplicationBootstrap {
  private readonly logger = new Logger(GalleryUploadInterceptor.name);
  private readonly root = join(environment.appDataPath, 'gallery-uploads');

  constructor(private readonly settings: SettingsService) {}

  private async ensureRoot() {
    await mkdir(this.root, { recursive: true });
    if (!(await lstat(this.root)).isDirectory()) throw new InternalServerErrorException('api.upload.writeFailed');
  }

  async onApplicationBootstrap() {
    // Manual uploads cannot resume. Before the server listens, no request owns these directories.
    try {
      await this.ensureRoot();
      for (const entry of await readdir(this.root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^upload-[a-zA-Z0-9]{6}$/.test(entry.name)) {
          await this.cleanup(join(this.root, entry.name));
        }
      }
    } catch (error) {
      this.logger.warn(`Could not inspect Gallery staging${formatErrorCode(error)}.`);
    }
  }

  private async cleanup(directory: string) {
    try {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      this.logger.warn(`Could not remove a staged Gallery upload${formatErrorCode(error)}.`);
    }
  }

  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<Request>();
    let directory: string | undefined;
    try {
      await this.ensureRoot();
      directory = await mkdtemp(join(this.root, 'upload-'));
      request.signal.throwIfAborted();
      return await receiveUpload(context, next, directory, this.settings.getSettings().maxUploadSize);
    } catch (error) {
      if (request.signal.aborted) throw Err.BadRequest('api.upload.canceled');
      if (error instanceof HttpException) throw error;
      const { code, syscall } = error as NodeJS.ErrnoException;
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        throw new HttpException({ message: 'api.upload.storageFull' }, HttpStatus.INSUFFICIENT_STORAGE);
      }
      if (syscall) throw new InternalServerErrorException('api.upload.writeFailed');
      throw error;
    } finally {
      if (directory) await this.cleanup(directory);
    }
  }
}
