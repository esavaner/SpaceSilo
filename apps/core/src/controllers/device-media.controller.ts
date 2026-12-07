import { Body, Controller, Post } from '@nestjs/common';
import { DeviceMediaHashCheckRequest, type TokenPayload } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { DeviceMediaService } from '@/services/device-media.service';

@Controller('gallery/device-media')
export class DeviceMediaController {
  constructor(private readonly deviceMedia: DeviceMediaService) {}

  @Post('check')
  check(@Body() dto: DeviceMediaHashCheckRequest, @User() user: TokenPayload) {
    return this.deviceMedia.check(dto, user);
  }
}
