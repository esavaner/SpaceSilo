import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { finalize, type Observable } from 'rxjs';
import { Err } from './api-message';
import { FileScope } from './file-scope';
import { SettingsService } from '@/services/settings.service';

@Injectable()
export class FilesUploadInterceptor implements NestInterceptor {
  constructor(private readonly settingsService: SettingsService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const scope = new FileScope();
    const maxBytes = this.settingsService.getMaxUploadSize();
    try {
      const Interceptor = FileInterceptor('file', {
        dest: scope.uploads().path,
        limits: { fileSize: maxBytes, files: 1 },
      });
      const result = await new Interceptor().intercept(context, next);
      return result.pipe(finalize(() => scope[Symbol.dispose]()));
    } catch (error) {
      scope[Symbol.dispose]();
      if (error instanceof PayloadTooLargeException) {
        throw Err.FileTooLarge(maxBytes);
      }
      throw error;
    }
  }
}
