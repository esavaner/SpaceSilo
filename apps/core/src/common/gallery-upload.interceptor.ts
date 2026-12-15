import {
  BadRequestException,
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
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { lastValueFrom, of } from 'rxjs';
import { SettingsService } from '@/services/settings.service';
import { Err } from './api-message';
import { environment } from './env.validation';
import { formatErrorCode } from './utils';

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

  private async parse(context: ExecutionContext, next: CallHandler, directory: string) {
    const Interceptor = FileInterceptor('file', {
      dest: directory,
      limits: { fileSize: this.settings.getMaxUploadSize(), files: 1, fields: 3 },
    });
    try {
      return await new Interceptor().intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw new PayloadTooLargeException('api.upload.tooLarge');
      if (error instanceof BadRequestException) throw Err.BadRequest('api.commonErrorBadRequest');
      throw error;
    }
  }

  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<Request>();
    let directory: string | undefined;
    try {
      await this.ensureRoot();
      directory = await mkdtemp(join(this.root, 'upload-'));
      request.signal.throwIfAborted();
      const result = await this.parse(context, next, directory);
      // Include validation and the controller in the lifetime of the staged file.
      return of(await lastValueFrom(result));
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
