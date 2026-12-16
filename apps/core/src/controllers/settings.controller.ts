import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { StartMediaJobRequest, type SettingsResponse, UpdateSettingsRequest } from '@repo/shared/server';
import { Roles } from '@/decorators/roles.decorator';
import { MediaJobsService } from '@/services/media-jobs.service';
import { SettingsService } from '@/services/settings.service';

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly jobs: MediaJobsService
  ) {}

  @Get('media/jobs')
  @Roles('owner')
  getMediaJob() {
    return this.jobs.getState();
  }

  @Get('media/storage')
  @Roles('owner')
  getMediaStorage() {
    return this.jobs.storage();
  }

  @Get('media/has-previews')
  @Roles('owner')
  hasPreviews() {
    return this.jobs.hasPreviews();
  }

  @Post('media/jobs')
  @Roles('owner')
  startMediaJob(@Body() dto: StartMediaJobRequest) {
    return this.jobs.start(dto);
  }

  @Get()
  @Roles('owner')
  getSettings(): SettingsResponse {
    return this.settingsService.getSettings();
  }

  @Patch()
  @Roles('owner')
  updateSettings(@Body() dto: UpdateSettingsRequest): Promise<SettingsResponse> {
    return this.jobs.withSettingsLock(() => this.settingsService.updateSettings(dto), dto);
  }
}
