import { Body, Controller, Get, Patch } from '@nestjs/common';
import { type SettingsResponse, UpdateSettingsRequest } from '@repo/shared/server';
import { Roles } from '@/decorators/roles.decorator';
import { SettingsService } from '@/services/settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @Roles('owner')
  getSettings(): Promise<SettingsResponse> {
    return this.settingsService.getSettings();
  }

  @Patch()
  @Roles('owner')
  updateSettings(@Body() dto: UpdateSettingsRequest): Promise<SettingsResponse> {
    return this.settingsService.updateSettings(dto);
  }
}
