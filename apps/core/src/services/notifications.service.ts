import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ACTIVITY_HISTORY_LIMIT, compareNewest, hasServerWideAccess, serverWideRoles } from '@repo/shared/common';
import type {
  BackupWarning,
  NotificationEvent,
  NotificationResponse,
  SetNotificationReadRequest,
  TokenPayload,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { ShelvesService, visibleInvites } from './shelves.service';

type Outcome = Exclude<NotificationEvent, { kind: 'invite' }>;
type AdminOutcome = Outcome & ({ kind: 'scan'; userId: string } | { kind: 'backup' | 'backupWarning'; userId?: never });

function visibleOutcomes(user: TokenPayload) {
  const kinds = ['upload'];
  if (hasServerWideAccess(user.role)) kinds.push('scan', 'backup', 'backupWarning');
  return { userId: user.sub, OR: kinds.map((kind) => ({ key: { startsWith: kind + ':' } })) };
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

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

  // Only the initiating admin sees a scan. Backups also run without an initiator.
  async recordAdminOutcome(outcomeId: string, { userId, ...event }: AdminOutcome) {
    if (event.kind === 'scan' && !userId) return;
    try {
      const recipients = await this.prisma.user.findMany({
        where: { id: userId, role: { in: [...serverWideRoles] }, disabledAt: null, deletedAt: null },
        select: { id: true },
      });
      await Promise.all(recipients.map(({ id }) => this.record(id, outcomeId, event)));
    } catch {
      this.logger.warn(`Could not save ${event.kind} notification`);
    }
  }

  async syncBackupWarnings(warnings: Map<string, BackupWarning>) {
    // Keep read state and the original timestamp until the condition changes.
    await this.prisma.notification.deleteMany({
      where: { key: { startsWith: 'backupWarning:', notIn: [...warnings.keys()].map((id) => 'backupWarning:' + id) } },
    });
    for (const [id, event] of warnings) await this.recordAdminOutcome(id, event);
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
        where: { ...visibleInvites(user), id: id?.replace(/^invite:/, ''), read: !read },
        data: { read },
      }),
    ]);
  }
}
