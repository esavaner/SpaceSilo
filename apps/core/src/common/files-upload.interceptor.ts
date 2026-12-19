import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { mkdtempDisposableSync } from 'node:fs';
import { join } from 'node:path';
import { lastValueFrom, of } from 'rxjs';
import { Err } from './api-message';
import { FileScope } from './file-scope';
import { SettingsService } from '@/services/settings.service';

@Injectable()
export class FilesUploadInterceptor implements NestInterceptor {
  constructor(private readonly settingsService: SettingsService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    using scope = new FileScope();
    using staging = mkdtempDisposableSync(join(scope.uploads().path, 'upload-'));
    const maxBytes = this.settingsService.getMaxUploadSize();
    try {
      const Interceptor = FileInterceptor('file', {
        dest: staging.path,
        limits: { fileSize: maxBytes, files: 1, fields: 4, fieldSize: 16 * 1024 },
      });
      const result = await new Interceptor().intercept(context, next);
      // Validation can reject a completed upload before the controller receives it.
      return of(await lastValueFrom(result));
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw Err.FileTooLarge(maxBytes);
      }
      throw error;
    }
  }
}
