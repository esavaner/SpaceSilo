import { Injectable } from '@nestjs/common';
import { buildAlbumPath, uniqueIds, type ShelfAccessRequirement } from '@repo/shared/common';
import { PrismaService } from '@/common/prisma.service';
import {
  ALBUM_SELECT,
  type AlbumPlacementResponse,
  type AlbumResponse,
  type AlbumSearchResponse,
  type AlbumSummary,
  type CreateAlbumRequest,
  type DeleteAlbumRequest,
  type FindAlbumsRequest,
  type GalleryImageResponse,
  Prisma,
  type SearchAlbumsRequest,
  type SyncAlbumMembershipResponse,
  type TokenPayload,
  type UpdateAlbumRequest,
} from '@repo/shared/server';
import { MediaDerivativesService } from './media-derivatives.service';
import { albumDescendants } from '@/common/gallery-page';
import { Err } from '@/common/api-message';
import { ShelfAccessService } from './shelf-access.service';

const connectIds = (ids: string[]) => ids.map((id) => ({ id }));

type GalleryAlbumRecord = AlbumSummary & {
  shelfName: string;
  coverId: string | null;
  derivativeDueAt: Date | null;
  thumbnailPath: string | null;
};

@Injectable()
export class AlbumService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: MediaDerivativesService,
    private readonly shelfAccess: ShelfAccessService
  ) {}

  async findAccessibleAlbumOrThrow(id: string, user: TokenPayload, required: ShelfAccessRequirement) {
    const album = await this.prisma.album.findUnique({
      where: { id },
      select: { id: true, parentId: true, shelfId: true, deletedAt: true },
    });

    if (!album) throw Err.NotFound('api.albumsErrorNotFound');

    await this.shelfAccess.assert(user, album.shelfId, required);

    if (album.deletedAt) throw Err.NotFound('api.albumsErrorNotFound');

    return album;
  }

  private async ensureNoCycle(albumId: string, parentId: string) {
    if (parentId === albumId) throw Err.BadRequest('api.albumsSelfParent');
    const visited = new Set([albumId]);
    let current: string | null = parentId;
    while (current) {
      if (visited.has(current)) throw Err.BadRequest('api.albumsCycle');
      visited.add(current);
      const album: { parentId: string | null } | null = await this.prisma.album.findUnique({
        where: { id: current },
        select: { parentId: true },
      });
      if (!album) throw Err.NotFound('api.albumsParentErrorNotFound');
      current = album.parentId;
    }
  }

  async refreshAlbums(albumIds: string[], db: Prisma.TransactionClient = this.prisma) {
    if (!albumIds.length) return;
    // Recompute overlapping branches together. Only unaffected children can supply a cached date.
    // Carry the new dates up active branches, including null when the last photo was removed.
    await db.$executeRaw`
      WITH RECURSIVE affected AS (
        SELECT id, "parentId", "deletedAt" FROM "Album" WHERE id = ANY(${albumIds}::text[])
        UNION
        SELECT a.id, a."parentId", a."deletedAt" FROM "Album" a JOIN affected c ON c."parentId" = a.id
      ), dates(id, latest) AS (
        SELECT a.id, max(m."capturedAt")
        FROM affected a LEFT JOIN "_AlbumToMedia" am ON am."A" = a.id
        LEFT JOIN "Media" m ON m.id = am."B" AND m."deletedAt" IS NULL
        GROUP BY a.id
        UNION ALL
        SELECT c."parentId", max(c."capturedAt")
        FROM "Album" c JOIN affected a ON a.id = c."parentId"
        WHERE c."deletedAt" IS NULL AND c.id NOT IN (SELECT id FROM affected)
        GROUP BY c."parentId"
        UNION
        SELECT a."parentId", d.latest FROM dates d JOIN affected a ON a.id = d.id
        WHERE a."parentId" IS NOT NULL AND a."deletedAt" IS NULL
      )
      UPDATE "Album" a SET "capturedAt" = d.latest, "updatedAt" = ${new Date()}
      FROM (SELECT id, max(latest) AS latest FROM dates GROUP BY id) d
      WHERE a.id = d.id AND a."capturedAt" IS DISTINCT FROM d.latest`;
  }

  async refreshCapturedAtForMedia(mediaIds: string[], db: Prisma.TransactionClient = this.prisma) {
    const ids = uniqueIds(mediaIds);
    if (!ids.length) return;

    const albums = await db.album.findMany({
      where: { deletedAt: null, media: { some: { id: { in: ids } } } },
      select: { id: true },
    });

    await this.refreshAlbums(
      albums.map((album) => album.id),
      db
    );
  }

  // Hydrate only the authorized IDs on the final mixed page. Prefer direct
  // covers, then the newest eligible photo in active same-shelf descendants.
  async galleryAlbumTiles(db: Prisma.TransactionClient, ids: string[]) {
    if (!ids.length) return [];
    // Prisma's nested _count groups the whole library before filtering by album.
    // Correlated counts visit the page's memberships and immediate children only.
    // A trashed album has no descendant cover fallback.
    const albums = await db.$queryRaw<GalleryAlbumRecord[]>`
      WITH RECURSIVE album_tree AS (
        SELECT a."id" AS "rootId", a."id", a."shelfId", a."deletedAt" IS NULL AS active
        FROM "Album" a
        WHERE a."id" IN (${Prisma.join(ids)})
        UNION
        SELECT t."rootId", child."id", child."shelfId", true
        FROM "Album" child
        JOIN album_tree t ON child."parentId" = t."id"
        WHERE t.active AND child."deletedAt" IS NULL AND child."shelfId" = t."shelfId"
      ), members AS (
        -- Find the latest eligible date while counting members. Scanning the shelf
        -- newest-first can probe every newer photo for an album of old photos.
        SELECT t.*, dates.* FROM album_tree t
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS "photoCount",
            max(m."capturedAt") FILTER (
              WHERE m."shelfId" = t."shelfId" AND (m."thumbnailPath" IS NOT NULL OR m."derivativeDueAt" IS NOT NULL)
            ) AS latest
          FROM "_AlbumToMedia" am JOIN "Media" m ON m.id = am."B"
          WHERE am."A" = t.id AND m."deletedAt" IS NULL
        ) dates
      ), covers AS (
        SELECT DISTINCT ON (t."rootId") t."rootId", m.id, m."derivativeDueAt", m."thumbnailPath"
        FROM members t
        CROSS JOIN LATERAL (
          SELECT m.id, m."derivativeDueAt", m."thumbnailPath", m."capturedAt", m."createdAt"
          FROM "_AlbumToMedia" am JOIN "Media" m ON m.id = am."B"
          WHERE am."A" = t.id AND m."capturedAt" = t.latest
            AND m."deletedAt" IS NULL AND m."shelfId" = t."shelfId"
            AND (m."thumbnailPath" IS NOT NULL OR m."derivativeDueAt" IS NOT NULL)
          ORDER BY m."createdAt" DESC, m.id DESC
          LIMIT 1
        ) m
        ORDER BY t."rootId", (t.id = t."rootId") DESC, m."capturedAt" DESC, m."createdAt" DESC, m.id DESC
      )
      SELECT a.id, a.name, a."shelfId", s.name AS "shelfName", a."parentId", a."createdAt", a."capturedAt",
        c.id AS "coverId", c."derivativeDueAt", c."thumbnailPath",
        direct."photoCount",
        (SELECT count(*)::int FROM "Album" child
          WHERE child."parentId" = a.id AND child."deletedAt" IS NULL) AS "subalbumCount"
      FROM "Album" a JOIN "Shelf" s ON s.id = a."shelfId"
      JOIN members direct ON direct."rootId" = a.id AND direct.id = a.id
      LEFT JOIN covers c ON c."rootId" = a.id
      WHERE a.id IN (${Prisma.join(ids)})
    `;
    return albums.map(({ coverId, thumbnailPath, derivativeDueAt, parentId, ...summary }) => {
      const item: GalleryImageResponse = {
        ...summary,
        type: 'album',
        thumbnailPath: coverId && !derivativeDueAt ? this.assets.thumbnailUrl(coverId) : undefined,
        thumbnailPending: Boolean(derivativeDueAt),
        parentAlbumId: parentId,
      };
      return { item, path: derivativeDueAt ? null : thumbnailPath };
    });
  }

  async create(createAlbumDto: CreateAlbumRequest, user: TokenPayload): Promise<AlbumResponse> {
    const parentId = createAlbumDto.parentId ?? null;
    const parent = parentId ? await this.findAccessibleAlbumOrThrow(parentId, user, 'edit') : null;
    const shelfId = await this.shelfAccess.resolveShelfId(user, createAlbumDto.shelfId ?? parent?.shelfId);

    if (parent && parent.shelfId !== shelfId) {
      throw Err.BadRequest('api.albumsShelfMismatch');
    }

    const photoIds = await this.shelfAccess.editablePhotoIds(user, createAlbumDto.photoIds, shelfId);

    const createdAlbum = await this.prisma.album.create({
      data: {
        name: createAlbumDto.name,
        ownerId: user.sub,
        shelfId,
        parentId,
        media: photoIds.length ? { connect: connectIds(photoIds) } : undefined,
      },
      select: ALBUM_SELECT,
    });

    if (photoIds.length) await this.refreshAlbums([createdAlbum.id]);
    return createdAlbum;
  }

  async changePhotos(id: string, ids: string[], action: 'connect' | 'disconnect', user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    const photoIds = await this.shelfAccess.editablePhotoIds(user, ids, album.shelfId);

    let changes = connectIds(photoIds);
    if (action === 'disconnect' && photoIds.length) {
      const current = await this.prisma.album.findUniqueOrThrow({
        where: { id: album.id },
        select: { media: { where: { id: { in: photoIds } }, select: { id: true } } },
      });
      changes = current.media;
    }
    if (changes.length) {
      await this.prisma.album.update({
        where: { id: album.id },
        data: { media: { [action]: changes } },
      });
      await this.refreshAlbums([album.id]);
    }

    if (action === 'disconnect') return { count: changes.length };
    const placement = await this.albumMembership(album.id, album.shelfId, photoIds);
    if (!placement) throw Err.NotFound('api.albumsErrorNotFound');
    return placement;
  }

  private async albumMembership(
    id: string,
    shelfId: string,
    photoIds: string[]
  ): Promise<AlbumPlacementResponse | null> {
    const album = await this.prisma.album.findFirst({
      where: { id, shelfId, deletedAt: null },
      select: {
        id: true,
        media: { where: { id: { in: photoIds }, shelfId, deletedAt: null }, select: { id: true } },
      },
    });
    return album ? { id, shelfId, deletedAt: null, photoIds: album.media.map((media) => media.id) } : null;
  }

  async syncMembership(id: string, photoIds: string[], user: TokenPayload): Promise<SyncAlbumMembershipResponse> {
    const shelfId = await this.shelfAccess.resolveShelfId(user);
    const album = await this.albumMembership(id, shelfId, photoIds);
    return { available: Boolean(album), photoIds: album?.photoIds ?? [] };
  }

  async findAll(query: FindAlbumsRequest, user: TokenPayload): Promise<AlbumSummary[]> {
    if (query.parentId) {
      await this.findAccessibleAlbumOrThrow(query.parentId, user, 'read');
    }

    const albums = await this.prisma.album.findMany({
      where: {
        shelf: this.shelfAccess.accessibleShelfFilter(user),
        shelfId: query.shelfId || undefined,
        parentId: query.parentId,
        deletedAt: null,
      },
      orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      select: {
        ...ALBUM_SELECT,
        capturedAt: true,
        createdAt: true,
        _count: {
          select: { media: { where: { deletedAt: null } }, subalbums: { where: { deletedAt: null } } },
        },
      },
    });

    return albums.map(({ _count, ...album }) => ({
      ...album,
      photoCount: _count.media,
      subalbumCount: _count.subalbums,
    }));
  }

  async search(query: SearchAlbumsRequest, user: TokenPayload): Promise<AlbumSearchResponse[]> {
    const searchQuery = query.query.trim();
    if (!searchQuery) {
      return [];
    }

    const shelf = this.shelfAccess.accessibleShelfFilter(user);
    const matchingAlbums = await this.prisma.album.findMany({
      where: {
        shelf,
        shelfId: query.shelfId || undefined,
        deletedAt: null,
        name: { contains: searchQuery, mode: 'insensitive' },
      },
      orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      take: query.limit ?? 50,
      select: ALBUM_SELECT,
    });

    const albumsById = new Map(matchingAlbums.map((album) => [album.id, album]));
    const unseenParentIds = (albums: typeof matchingAlbums) =>
      albums.flatMap((album) => (album.parentId && !albumsById.has(album.parentId) ? [album.parentId] : []));
    let parentIds = unseenParentIds(matchingAlbums);

    while (parentIds.length > 0) {
      const parentAlbums = await this.prisma.album.findMany({
        where: {
          id: { in: parentIds },
          shelf,
          deletedAt: null,
        },
        select: ALBUM_SELECT,
      });

      if (!parentAlbums.length) {
        break;
      }

      parentAlbums.forEach((album) => albumsById.set(album.id, album));
      parentIds = unseenParentIds(parentAlbums);
    }

    return matchingAlbums.map((album) => ({ ...album, path: buildAlbumPath(albumsById, album.id) }));
  }

  async update(id: string, { parentId, name }: UpdateAlbumRequest, user: TokenPayload): Promise<AlbumResponse> {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    if (parentId) {
      const parent = await this.findAccessibleAlbumOrThrow(parentId, user, 'edit');
      if (parent.shelfId !== album.shelfId) throw Err.BadRequest('api.albumsShelfMismatch');
      await this.ensureNoCycle(id, parentId);
    }
    const updated = await this.prisma.album.update({
      where: { id, deletedAt: null },
      data: { name, parentId },
      select: ALBUM_SELECT,
    });
    if (updated.parentId !== album.parentId) {
      await this.refreshAlbums(album.parentId ? [id, album.parentId] : [id]);
    }
    return updated;
  }

  async remove(id: string, { childAction }: DeleteAlbumRequest, user: TokenPayload) {
    const { shelfId } = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    await this.prisma.$transaction(async (tx) => {
      // One selection can trash a parent and its child in parallel. Finish each reparenting before the next.
      await tx.$queryRaw`SELECT id FROM "Shelf" WHERE id = ${shelfId} FOR NO KEY UPDATE`;
      const deletedAt = new Date();
      const { parentId } = await tx.album.update({
        where: { id, shelfId, deletedAt: null },
        data: { deletedAt, media: { set: [] } },
        select: { parentId: true },
      });
      if (childAction === 'move-to-parent') {
        await tx.album.updateMany({
          where: { parentId: id, shelfId, deletedAt: null },
          data: { parentId },
        });
      } else if (childAction === 'delete-recursively') {
        // Detach only the albums changed by this statement, never the photos themselves.
        await tx.$executeRaw`
          ${albumDescendants(id, shelfId)}, removed AS (
            UPDATE "Album" SET "deletedAt" = ${deletedAt}, "updatedAt" = ${deletedAt}
            WHERE id IN (SELECT id FROM descendants)
            RETURNING id
          )
          DELETE FROM "_AlbumToMedia" WHERE "A" IN (SELECT id FROM removed)`;
      }
      if (parentId) await this.refreshAlbums([parentId], tx);
    });
    return { id };
  }

  // Walk up to collect deleted ancestors, then pass the nearest surviving parent down each branch.
  restoreTrashed(shelfIds: string[], ids: string[] | 'all', cutoff: Date) {
    return this.prisma.$transaction(async (tx) => {
      const restored = await tx.$queryRaw<{ id: string }[]>`
        WITH RECURSIVE selected AS (
          SELECT id, "parentId", "shelfId" FROM "Album"
          WHERE "shelfId" = ANY(${shelfIds}::text[]) AND "deletedAt" <= ${cutoff}
            ${ids === 'all' ? Prisma.empty : Prisma.sql`AND id = ANY(${ids}::text[])`}
          ORDER BY id FOR UPDATE
        ), branch AS (
          SELECT * FROM selected
          UNION
          SELECT p.id, p."parentId", p."shelfId" FROM "Album" p
          JOIN branch c ON p.id = c."parentId" AND p."shelfId" = c."shelfId"
          WHERE p."deletedAt" IS NOT NULL
        ), placement AS (
          SELECT b.id, b."shelfId", p.id AS parent FROM branch b
          LEFT JOIN "Album" p ON p.id = b."parentId" AND p."shelfId" = b."shelfId"
          WHERE p."deletedAt" IS NULL
          UNION ALL
          SELECT c.id, c."shelfId", COALESCE(s.id, p.parent) FROM placement p
          JOIN branch c ON c."parentId" = p.id AND c."shelfId" = p."shelfId"
          LEFT JOIN selected s ON s.id = p.id
        )
        UPDATE "Album" a SET "deletedAt" = NULL, "updatedAt" = ${new Date()}, "parentId" = p.parent
        FROM selected s LEFT JOIN placement p ON p.id = s.id
        WHERE a.id = s.id RETURNING a.id`;
      await this.refreshAlbums(
        restored.map(({ id }) => id),
        tx
      );
      return { count: restored.length };
    });
  }
}
