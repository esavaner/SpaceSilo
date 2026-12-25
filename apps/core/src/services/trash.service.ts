import { Injectable, NotFoundException } from '@nestjs/common';
import { requiredTrashAccess, TRASH_DAY_MS, TRASH_PAGE_SIZE } from '@repo/shared/common';
import {
  Prisma,
  type TokenPayload,
  type TrashActionRequest,
  type TrashPageRequest,
  type TrashPageResponse,
  type TrashRetention,
} from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { FileScope, visibleStats } from '@/common/file-scope';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from './album.service';
import { FilesService } from './files.service';
import { GroupAccessService } from './group-access.service';
import { MediaService } from './media.service';

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly files: FilesService,
    private readonly media: MediaService,
    private readonly albums: AlbumService
  ) {}

  async retention(db: Prisma.TransactionClient = this.prisma): Promise<TrashRetention> {
    const { trashRetentionDays } = await db.instanceSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { trashRetentionDays: true },
    });
    return { days: trashRetentionDays };
  }

  async updateRetention({ days }: TrashRetention) {
    await this.prisma.instanceSettings.update({ where: { id: 1 }, data: { trashRetentionDays: days } });
    return { days };
  }

  async page({ section, groupIds, skip, take }: TrashPageRequest, user: TokenPayload): Promise<TrashPageResponse> {
    const groups = await this.access.findAccessibleGroupIds(user, 'read', groupIds);
    if (!groups.length) return { items: [], counts: [] };

    // Page albums and photos together, including ties at a bulk deletion timestamp.
    const scope = Prisma.sql`"groupId" IN (${Prisma.join(groups)}) AND "deletedAt" IS NOT NULL`;
    const rows = {
      photos: Prisma.sql`
        SELECT 'photo' AS kind, id, "groupId", "deletedAt", path AS name, false AS "isDirectory"
        FROM "Media" WHERE ${scope}
        UNION ALL
        SELECT 'album', id, "groupId", "deletedAt", name, false FROM "Album" WHERE ${scope}`,
      files: Prisma.sql`
        SELECT 'file' AS kind, id, "groupId", "deletedAt", "originalPath" AS name, "isDirectory"
        FROM "TrashedFile" WHERE ${scope}`,
      notes: Prisma.sql`
        SELECT 'note' AS kind, id, "groupId", "deletedAt", left(coalesce(title, content), 120) AS name,
          false AS "isDirectory" FROM "Note" WHERE ${scope}`,
    }[section];

    const page = await this.prisma.$transaction(
      async (tx) => {
        const counts = await tx.$queryRaw<TrashPageResponse['counts']>`
        SELECT kind, "groupId", count(*)::int AS count FROM (${rows}) t GROUP BY kind, "groupId"`;
        const items = await tx.$queryRaw<TrashPageResponse['items']>`
        SELECT * FROM (${rows}) t ORDER BY "deletedAt" DESC, kind, id DESC LIMIT ${take ?? TRASH_PAGE_SIZE} OFFSET ${skip}`;
        if (section === 'photos' && items.length) {
          const { days } = await this.retention(tx);
          const tiles = await this.media.galleryTiles(
            tx,
            items.map(({ kind, id }) => ({ type: kind, id }))
          );
          for (const [index, item] of items.entries()) {
            if (days && item.kind === 'photo')
              item.expiresAt = new Date(item.deletedAt.getTime() + days * TRASH_DAY_MS);
            item.gallery = tiles[index];
          }
        }
        return { items, counts };
      },
      { isolationLevel: 'RepeatableRead' }
    );
    if (section === 'files') {
      // Only inspect the returned page, after releasing the database transaction.
      const files = page.items.filter((item) => !item.isDirectory);
      for (const [groupId, items] of Map.groupBy(files, (item) => item.groupId)) {
        using scope = new FileScope();
        try {
          const trash = scope.directory(groupId, '', false, true);
          for (const item of items) {
            const stats = await visibleStats(trash, item.id);
            if (stats?.isFile()) item.size = stats.size;
          }
        } catch (error) {
          // A concurrent restore or purge can leave the directory unavailable.
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
    }
    return page;
  }

  async change({ action, groupIds, kind, ids }: TrashActionRequest, user: TokenPayload) {
    const restore = action === 'restore';
    const required = requiredTrashAccess(kind, action);
    const allowed = new Set(await this.access.findAccessibleGroupIds(user, required, groupIds));
    if (groupIds.some((id) => !allowed.has(id))) throw Err.Forbidden('api.groupsAccessDenied');

    // Do not sweep up newly trashed items while processing a large batch.
    const cutoff = new Date();
    const where = {
      groupId: { in: groupIds },
      deletedAt: { lte: cutoff },
      ...(ids !== 'all' && { id: { in: ids } }),
    };
    if (kind === 'file') return this.files.changeTrash(where, restore);
    if (kind === 'note') {
      return restore
        ? this.prisma.note.updateMany({ where, data: { deletedAt: null } })
        : this.prisma.note.deleteMany({ where });
    }
    if (kind === 'album') {
      return restore ? this.albums.restoreTrashed(groupIds, ids, cutoff) : this.prisma.album.deleteMany({ where });
    }

    return this.media.changeTrash(where, action, user);
  }
}
