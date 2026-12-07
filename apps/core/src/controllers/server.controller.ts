import { Body, Controller, Get, Patch } from '@nestjs/common';
import { UpdateServerStateRequest, type ServerStateResponse } from '@repo/shared/server';
import { Auth, AuthType } from '@/decorators/auth.decorator';
import { Roles } from '@/decorators/roles.decorator';
import { SettingsService } from '@/services/settings.service';

@Controller('server')
export class ServerController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get('state')
  @Auth(AuthType.None)
  getState(): ServerStateResponse {
    return this.settingsService.getServerState();
  }

  @Patch('state')
  @Roles('owner')
  updateState(@Body() dto: UpdateServerStateRequest): Promise<ServerStateResponse> {
    return this.settingsService.updateServerState(dto);
  }
}
