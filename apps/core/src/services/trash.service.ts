import { Injectable } from '@nestjs/common';
import { TRASH_DAY_MS } from '@repo/shared/common';
import {
  Prisma,
  type TokenPayload,
  type TrashActionRequest,
  type TrashPageRequest,
  type TrashPageResponse,
  type TrashRetention,
} from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService } from './album.service';
import { FilesService } from './files.service';
import { GroupAccess, GroupAccessService } from './group-access.service';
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
    const groups = await this.access.findAccessibleGroupIds(user, GroupAccess.read, groupIds);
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

    return this.prisma.$transaction(
      async (tx) => {
        const counts = await tx.$queryRaw<TrashPageResponse['counts']>`
        SELECT kind, "groupId", count(*)::int AS count FROM (${rows}) t GROUP BY kind, "groupId"`;
        const items = await tx.$queryRaw<TrashPageResponse['items']>`
        SELECT * FROM (${rows}) t ORDER BY "deletedAt" DESC, kind, id DESC LIMIT ${take ?? 10} OFFSET ${skip}`;
        if (section === 'photos' && items.length) {
          const { days } = await this.retention(tx);
          // Only hydrate the current page with the same thumbnail and media metadata as Gallery.
          const ids = (kind: 'photo' | 'album') => items.filter((item) => item.kind === kind).map((item) => item.id);
          const photos = await this.media.findGalleryPhotos(tx, ids('photo'));
          const albums = await this.albums.findGalleryAlbums(tx, ids('album'));
          const photoTiles = new Map(photos.map((photo) => [photo.id, this.media.toGalleryImageResponse(photo)]));
          const albumTiles = new Map(albums.map((album) => [album.id, this.albums.toGalleryItemResponse(album)]));
          for (const item of items) {
            if (days && item.kind === 'photo')
              item.expiresAt = new Date(item.deletedAt.getTime() + days * TRASH_DAY_MS);
            item.gallery = (item.kind === 'photo' ? photoTiles : albumTiles).get(item.id);
          }
        }
        return { items, counts };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  async change({ action, groupIds, kind, ids }: TrashActionRequest, user: TokenPayload) {
    const restore = action === 'restore';
    const required = restore || kind === 'file' ? GroupAccess.edit : GroupAccess.admin;
    const allowed = new Set(await this.access.findAccessibleGroupIds(user, required, groupIds));
    if (groupIds.some((id) => !allowed.has(id))) throw Err.Forbidden('api.groupsAccessDenied');

    // Do not sweep up newly trashed items while processing a large batch.
    const cutoff = new Date();
    if (kind === 'file') return this.files.changeTrash(groupIds, ids, restore, cutoff);

    const where = {
      groupId: { in: groupIds },
      deletedAt: { lte: cutoff },
      ...(ids !== 'all' && { id: { in: ids } }),
    };
    if (kind === 'note') {
      return restore
        ? this.prisma.note.updateMany({ where, data: { deletedAt: null } })
        : this.prisma.note.deleteMany({ where });
    }
    if (kind === 'album') {
      if (!restore) return this.prisma.album.deleteMany({ where });
      const albums = await this.prisma.album.findMany({ where, select: { id: true, parentId: true } });
      // Restore selected ancestors first so recursive deletions retain their hierarchy.
      const pending = new Map(albums.map(({ id, parentId }) => [id, parentId]));
      for (const album of albums) {
        const chain: string[] = [];
        let id: string | null = album.id;
        while (id && pending.has(id)) {
          chain.push(id);
          const parent: string | null = pending.get(id) ?? null;
          pending.delete(id);
          id = parent;
        }
        for (const albumId of chain.reverse()) await this.albums.restore(albumId, user);
      }
      return { count: albums.length };
    }

    // Reuse the media lifecycle for sidecars, album dates and phone backup receipts.
    let count = 0;
    for (;;) {
      const photos = await this.prisma.media.findMany({ where, select: { id: true }, take: 200 });
      if (!photos.length) return { count };
      const photoIds = photos.map(({ id }) => id);
      const result = restore
        ? await this.media.restoreMany(photoIds, user)
        : await this.media.removeManyPermanently(photoIds, user);
      count += result.count;
    }
  }
}
