import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Observable } from 'rxjs';
import { Err } from './api-message';
import { environment } from './env.validation';
import { SettingsService } from '@/services/settings.service';

@Injectable()
export class FilesUploadInterceptor implements NestInterceptor {
  constructor(private readonly settingsService: SettingsService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const destination = path.join(environment.filesPath, '_uploads');
    fs.mkdirSync(destination, { recursive: true });
    const maxBytes = this.settingsService.getMaxUploadSize();
    const Interceptor = FileInterceptor('file', {
      dest: destination,
      limits: {
        fileSize: maxBytes,
        files: 1,
      },
    });

    try {
      return await new Interceptor().intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw Err.FileTooLarge(maxBytes);
      }
      throw error;
    }
  }
}
