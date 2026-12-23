import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Query, Res } from '@nestjs/common';
import {
  type NotificationFeedResponse,
  SetNotificationReadRequest,
  type TokenPayload,
  UploadNotificationRequest,
} from '@repo/shared/server';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { User } from '@/decorators/user.decorator';
import { NotificationsService } from '@/services/notifications.service';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  async list(
    @User() user: TokenPayload,
    @Query('revision') previous: string | undefined,
    @Res({ passthrough: true }) response: Response
  ): Promise<NotificationFeedResponse | undefined> {
    // Pending invitations and read states can change without a new history entry.
    const items = await this.notifications.list(user);
    const revision = createHash('sha256').update(JSON.stringify(items)).digest('base64url');
    if (revision === previous) {
      response.status(HttpStatus.NO_CONTENT);
      return;
    }
    return { revision, items };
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
