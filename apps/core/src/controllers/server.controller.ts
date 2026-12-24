import { Body, Controller, Get, Patch } from '@nestjs/common';
import { UpdateServerStateRequest, type ServerStateResponse } from '@repo/shared/server';
import { Auth, Roles } from '@/decorators/auth.decorator';
import { SettingsService } from '@/services/settings.service';

@Controller('server')
export class ServerController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get('state')
  @Auth('public')
  getState(): ServerStateResponse {
    return this.settingsService.getServerState();
  }

  @Patch('state')
  @Roles('owner')
  updateState(@Body() dto: UpdateServerStateRequest): Promise<ServerStateResponse> {
    return this.settingsService.updateServerState(dto);
  }
}
