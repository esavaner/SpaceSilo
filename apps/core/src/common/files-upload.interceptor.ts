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
import { environment } from './env.validation';
import { SettingsService } from '@/services/settings.service';

@Injectable()
export class FilesUploadInterceptor implements NestInterceptor {
  constructor(private readonly settingsService: SettingsService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const destination = path.join(environment.filesPath, '_uploads');
    fs.mkdirSync(destination, { recursive: true });
    const Interceptor = FileInterceptor('file', {
      dest: destination,
      limits: {
        fileSize: this.settingsService.getMaxUploadSize(),
        files: 1,
      },
    });

    try {
      return await new Interceptor().intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException('api.files.uploadTooLarge');
      }
      throw error;
    }
  }
}
