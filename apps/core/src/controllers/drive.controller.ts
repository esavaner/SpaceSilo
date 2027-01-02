import { Body, Controller, Get, Post, HttpCode } from '@nestjs/common';
import { DriveRequest } from '@repo/shared/server';
import { Roles } from '@/decorators/auth.decorator';
import { DriveService } from '@/services/drive.service';

@Controller('drive')
@Roles('owner')
export class DriveController {
  constructor(private readonly drive: DriveService) {}

  @Get()
  status() {
    return this.drive.status();
  }

  @Post('register')
  @HttpCode(204)
  register(@Body() dto: DriveRequest) {
    return this.drive.register(dto.revision);
  }

  @Post('preview')
  preview() {
    return this.drive.estimate();
  }

  @Post('run')
  @HttpCode(204)
  run(@Body() dto: DriveRequest) {
    return this.drive.run(dto.revision);
  }

  @Post('cleanup-preview')
  cleanupPreview() {
    return this.drive.cleanup();
  }

  @Post('cleanup')
  @HttpCode(204)
  cleanup(@Body() dto: DriveRequest) {
    return this.drive.cleanup(dto.revision);
  }
}
