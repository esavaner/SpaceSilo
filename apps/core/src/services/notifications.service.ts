import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ACTIVITY_HISTORY_LIMIT, compareNewest, hasServerWideAccess } from '@repo/shared/common';
import type {
  NotificationEvent,
  NotificationResponse,
  SetNotificationReadRequest,
  TokenPayload,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { ShelvesService } from './shelves.service';

type Outcome = Exclude<NotificationEvent, { kind: 'invite' }>;

function visibleOutcomes(user: TokenPayload) {
  const kinds = ['upload'];
  if (hasServerWideAccess(user.role)) kinds.push('scan');
  if (user.role === 'admin') kinds.push('backup');
  return { userId: user.sub, OR: kinds.map((kind) => ({ key: { startsWith: kind + ':' } })) };
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shelves: ShelvesService
  ) {}

  async record(userId: string, outcomeId: string, event: Outcome) {
    const key = `${event.kind}:${outcomeId}`;
    // A changed result after a retry becomes unread. Replaying the same callback leaves it alone.
    const changed = await this.prisma.$executeRaw`
      INSERT INTO "Notification" ("id", "userId", "key", "event")
      VALUES (${randomUUID()}, ${userId}, ${key}, ${JSON.stringify(event)}::jsonb)
      ON CONFLICT ("userId", "key") DO UPDATE
      SET "event" = EXCLUDED."event", "createdAt" = EXCLUDED."createdAt", "read" = false
      WHERE "Notification"."event" IS DISTINCT FROM EXCLUDED."event"
    `;
    if (changed) {
      await this.prisma.$executeRaw`
        DELETE FROM "Notification" WHERE "id" IN (
          SELECT "id" FROM "Notification" WHERE "userId" = ${userId}
          ORDER BY "createdAt" DESC, "id" DESC OFFSET ${ACTIVITY_HISTORY_LIMIT}
        )
      `;
    }
  }

  async list(user: TokenPayload): Promise<NotificationResponse[]> {
    // The pending invitation itself is the activity entry, so it never expires or goes stale in history.
    const [invites, outcomes] = await Promise.all([
      this.shelves.findInvites(user),
      this.prisma.notification.findMany({
        where: visibleOutcomes(user),
        select: { id: true, createdAt: true, read: true, event: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: ACTIVITY_HISTORY_LIMIT,
      }),
    ]);
    return [
      ...invites.map(({ read, ...invite }) => ({
        id: `invite:${invite.id}`,
        createdAt: invite.createdAt,
        read,
        event: { kind: 'invite' as const, invite },
      })),
      ...outcomes.map((item) => ({ ...item, event: item.event as Outcome })),
    ].sort(compareNewest);
  }

  async setRead(user: TokenPayload, { id, read }: SetNotificationReadRequest) {
    await this.prisma.$transaction([
      this.prisma.notification.updateMany({ where: { ...visibleOutcomes(user), id, read: !read }, data: { read } }),
      this.prisma.shelfInvite.updateMany({
        where: {
          id: id?.replace(/^invite:/, ''),
          inviteeId: user.sub,
          status: 'pending',
          shelf: { deletedAt: null, personal: false },
          read: !read,
        },
        data: { read },
      }),
    ]);
  }
}
