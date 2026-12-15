import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type TokenPayload,
  type TrashActionRequest,
  type TrashPageRequest,
  type TrashPageResponse,
} from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { AlbumService, GALLERY_ALBUM_SELECT } from './album.service';
import { FilesService } from './files.service';
import { GroupAccess, GroupAccessService } from './group-access.service';
import { MediaService, MEDIA_SUMMARY_SELECT } from './media.service';

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly files: FilesService,
    private readonly media: MediaService,
    private readonly albums: AlbumService
  ) {}

  async page({ section, groupIds, skip, take }: TrashPageRequest, user: TokenPayload): Promise<TrashPageResponse> {
    const accessible = new Set(await this.access.findAccessibleGroupIds(user));
    const groups = groupIds.filter((id) => accessible.has(id));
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
          // Only hydrate the current page with the same thumbnail and media metadata as Gallery.
          const ids = (kind: 'photo' | 'album') => items.filter((item) => item.kind === kind).map((item) => item.id);
          const photos = await tx.media.findMany({
            where: { id: { in: ids('photo') } },
            select: { ...MEDIA_SUMMARY_SELECT, deletedAt: true },
          });
          const albums = await tx.album.findMany({
            where: { id: { in: ids('album') } },
            select: GALLERY_ALBUM_SELECT,
          });
          const photoTiles = new Map(photos.map((photo) => [photo.id, this.media.toGalleryImageResponse(photo)]));
          const albumTiles = new Map(albums.map((album) => [album.id, this.albums.toGalleryItemResponse(album)]));
          for (const item of items) {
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
    const allowed = new Set(await this.access.findAccessibleGroupIds(user, required));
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
