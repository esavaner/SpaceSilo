import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { type TokenPayload } from '@repo/shared/server';
import { type Request } from 'express';
import { SettingsService } from '@/services/settings.service';

@Injectable()
export class ServerAvailabilityGuard implements CanActivate {
  constructor(private readonly settingsService: SettingsService) {}

  canActivate(context: ExecutionContext) {
    const user = context.switchToHttp().getRequest<Request & { user?: TokenPayload }>().user;
    if (user) {
      this.settingsService.assertServerAvailable(user.role);
    }
    return true;
  }
}
