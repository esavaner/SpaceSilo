import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post } from '@nestjs/common';
import { SetNotificationReadRequest, type TokenPayload, UploadNotificationRequest } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { NotificationsService } from '@/services/notifications.service';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@User() user: TokenPayload) {
    return this.notifications.list(user);
  }

  @Patch()
  @HttpCode(HttpStatus.NO_CONTENT)
  setRead(@User() user: TokenPayload, @Body() dto: SetNotificationReadRequest) {
    return this.notifications.setRead(user, dto);
  }

  @Post('upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  upload(@User() user: TokenPayload, @Body() dto: UploadNotificationRequest) {
    const { batchId, ...summary } = dto;
    return this.notifications.record(user.sub, batchId, { kind: 'upload', ...summary });
  }
}
