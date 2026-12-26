import { Injectable, NotFoundException } from '@nestjs/common';
import { requiredTrashAccess, TRASH_DAY_MS, TRASH_PAGE_SIZE } from '@repo/shared/common';
import {
  Prisma,
  type TokenPayload,
  type TrashActionRequest,
  type TrashActionResponse,
  type TrashPageRequest,
  type TrashPageResponse,
  type TrashRetention,
} from '@repo/shared/server';
import { FileScope, visibleStats } from '@/common/file-scope';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from './album.service';
import { FilesService } from './files.service';
import { trashRetention } from './gallery-purge.service';
import { ShelfAccessService } from './shelf-access.service';
import { MediaService } from './media.service';

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ShelfAccessService,
    private readonly files: FilesService,
    private readonly media: MediaService,
    private readonly albums: AlbumService
  ) {}

  retention() {
    return trashRetention(this.prisma);
  }

  async updateRetention({ days }: TrashRetention) {
    await this.prisma.instanceSettings.update({ where: { id: 1 }, data: { trashRetentionDays: days } });
    return { days };
  }

  async page({ section, shelfIds, skip, take }: TrashPageRequest, user: TokenPayload): Promise<TrashPageResponse> {
    const shelves = await this.access.findAccessibleShelfIds(user, 'read', shelfIds);
    if (!shelves.length) return { items: [], counts: [] };

    // Page albums and photos together, including ties at a bulk deletion timestamp.
    const scope = Prisma.sql`"shelfId" = ANY(${shelves}::text[]) AND "deletedAt" IS NOT NULL`;
    const rows = {
      photos: Prisma.sql`
        SELECT 'photo' AS kind, id, "shelfId", "deletedAt", path AS name, false AS "isDirectory"
        FROM "Media" WHERE ${scope}
        UNION ALL
        SELECT 'album', id, "shelfId", "deletedAt", name, false FROM "Album" WHERE ${scope}`,
      files: Prisma.sql`
        SELECT 'file' AS kind, id, "shelfId", "deletedAt", "originalPath" AS name, "isDirectory"
        FROM "TrashedFile" WHERE ${scope}`,
      notes: Prisma.sql`
        SELECT 'note' AS kind, id, "shelfId", "deletedAt", left(coalesce(title, content), 120) AS name,
          false AS "isDirectory" FROM "Note" WHERE ${scope}`,
    }[section];

    const page = await this.prisma.$transaction(
      async (tx) => {
        const counts = await tx.$queryRaw<TrashPageResponse['counts']>`
        SELECT kind, "shelfId", count(*)::int AS count FROM (${rows}) t GROUP BY kind, "shelfId"`;
        const items = await tx.$queryRaw<TrashPageResponse['items']>`
        SELECT * FROM (${rows}) t ORDER BY "deletedAt" DESC, kind, id DESC LIMIT ${take ?? TRASH_PAGE_SIZE} OFFSET ${skip}`;
        if (section === 'photos' && items.length) {
          const { days } = await trashRetention(tx);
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
      for (const [shelfId, items] of Map.groupBy(files, (item) => item.shelfId)) {
        using scope = new FileScope();
        try {
          const trash = scope.directory(shelfId, '', false, true);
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

  async change({ action, shelfIds, kind, ids }: TrashActionRequest, user: TokenPayload): Promise<TrashActionResponse> {
    await this.access.assertShelfScope(user, shelfIds, requiredTrashAccess(kind, action));
    const restore = action === 'restore';

    // Do not sweep up newly trashed items while processing a large batch.
    const cutoff = new Date();
    const where = {
      shelfId: { in: shelfIds },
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
      return restore ? this.albums.restoreTrashed(shelfIds, ids, cutoff) : this.prisma.album.deleteMany({ where });
    }

    return this.media.changeTrash(where, action, user);
  }
}
