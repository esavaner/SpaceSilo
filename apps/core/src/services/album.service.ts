import { Injectable } from '@nestjs/common';
import { buildAlbumPath, uniqueIds } from '@repo/shared/common';
import { PrismaService } from '@/common/prisma.service';
import {
  type AlbumBulkActionResponse,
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
import { GroupAccessService, type GroupAccessRequirement } from './group-access.service';

const connectIds = (ids: string[]) => ids.map((id) => ({ id }));

const ALBUM_SEARCH_SELECT = {
  id: true,
  name: true,
  parentId: true,
  groupId: true,
} satisfies Prisma.AlbumSelect;

const ALBUM_RESPONSE_SELECT = {
  ...ALBUM_SEARCH_SELECT,
  capturedAt: true,
  createdAt: true,
  group: { select: { name: true } },
  updatedAt: true,
  deletedAt: true,
  ownerId: true,
  media: { where: { deletedAt: null }, select: { id: true } },
  subalbums: { where: { deletedAt: null }, select: { id: true } },
} satisfies Prisma.AlbumSelect;

type GalleryAlbumRecord = AlbumSummary & {
  groupName: string;
  coverId: string | null;
  derivativeDueAt: Date | null;
  thumbnailPath: string | null;
};

@Injectable()
export class AlbumService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: MediaDerivativesService,
    private readonly groupAccess: GroupAccessService
  ) {}

  toGalleryItemResponse(album: GalleryAlbumRecord): GalleryImageResponse {
    const { coverId, thumbnailPath: _path, derivativeDueAt, parentId, ...summary } = album;
    return {
      ...summary,
      type: 'album',
      thumbnailPath: coverId && !derivativeDueAt ? this.assets.thumbnailUrl(coverId) : undefined,
      thumbnailPending: Boolean(derivativeDueAt),
      parentAlbumId: parentId,
    };
  }

  async findAccessibleAlbumOrThrow(
    id: string,
    user: TokenPayload,
    required: GroupAccessRequirement,
    state: 'active' | 'deleted' = 'active'
  ) {
    const album = await this.prisma.album.findUnique({
      where: { id },
      select: { id: true, parentId: true, groupId: true, deletedAt: true },
    });

    if (!album) throw Err.NotFound('api.albumsErrorNotFound');

    await this.groupAccess.assert(user, album.groupId, required);

    if ((state === 'active' && album.deletedAt) || (state === 'deleted' && !album.deletedAt)) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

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

  private async ensureEditablePhotos(photoIds: string[], user: TokenPayload, groupId: string) {
    if (!photoIds.length) return;
    const photos = await this.prisma.media.findMany({
      where: { id: { in: photoIds }, deletedAt: null },
      select: { groupId: true },
    });

    if (photos.length !== photoIds.length) throw Err.BadRequest('api.albumsPhotosMissing');
    if (photos.some((photo) => photo.groupId !== groupId)) {
      throw Err.BadRequest('api.albumsGroupMismatch');
    }

    await this.groupAccess.assert(user, groupId, 'edit');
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

  async findIdsForMedia(mediaIds: string[], db: Prisma.TransactionClient = this.prisma) {
    const ids = uniqueIds(mediaIds);
    if (!ids.length) return [];

    const albums = await db.album.findMany({
      where: { deletedAt: null, media: { some: { id: { in: ids } } } },
      select: { id: true },
    });

    return albums.map((album) => album.id);
  }

  async refreshCapturedAtForMedia(mediaIds: string[], db: Prisma.TransactionClient = this.prisma) {
    await this.refreshAlbums(await this.findIdsForMedia(mediaIds, db), db);
  }

  // Hydrate only the authorized IDs on the final mixed page. Prefer direct
  // covers, then the newest eligible photo in active same-group descendants.
  async findGalleryAlbums(db: Prisma.TransactionClient, ids: string[]): Promise<GalleryAlbumRecord[]> {
    if (!ids.length) return [];
    // Prisma's nested _count groups the whole library before filtering by album.
    // Correlated counts visit the page's memberships and immediate children only.
    // A trashed album has no descendant cover fallback.
    return db.$queryRaw<GalleryAlbumRecord[]>`
      WITH RECURSIVE album_tree AS (
        SELECT a."id" AS "rootId", a."id", a."groupId", a."deletedAt" IS NULL AS active
        FROM "Album" a
        WHERE a."id" IN (${Prisma.join(ids)})
        UNION
        SELECT t."rootId", child."id", child."groupId", true
        FROM "Album" child
        JOIN album_tree t ON child."parentId" = t."id"
        WHERE t.active AND child."deletedAt" IS NULL AND child."groupId" = t."groupId"
      ), covers AS (
        SELECT DISTINCT ON (t."rootId") t."rootId", m.id, m."derivativeDueAt", m."thumbnailPath"
        FROM album_tree t
        CROSS JOIN LATERAL (
          SELECT m.id, m."derivativeDueAt", m."thumbnailPath", m."capturedAt", m."createdAt"
          FROM "_AlbumToMedia" am JOIN "Media" m ON m.id = am."B"
          WHERE am."A" = t.id AND m."deletedAt" IS NULL AND m."groupId" = t."groupId"
            AND (m."thumbnailPath" IS NOT NULL OR m."derivativeDueAt" IS NOT NULL)
          ORDER BY m."capturedAt" DESC, m."createdAt" DESC, m.id DESC
          LIMIT 1
        ) m
        ORDER BY t."rootId", (t.id = t."rootId") DESC, m."capturedAt" DESC, m."createdAt" DESC, m.id DESC
      )
      SELECT a.id, a.name, a."groupId", g.name AS "groupName", a."parentId", a."createdAt", a."capturedAt",
        c.id AS "coverId", c."derivativeDueAt", c."thumbnailPath",
        (SELECT count(*)::int FROM "_AlbumToMedia" am JOIN "Media" m ON m.id = am."B"
          WHERE am."A" = a.id AND m."deletedAt" IS NULL) AS "photoCount",
        (SELECT count(*)::int FROM "Album" child
          WHERE child."parentId" = a.id AND child."deletedAt" IS NULL) AS "subalbumCount"
      FROM "Album" a JOIN "Group" g ON g.id = a."groupId"
      LEFT JOIN covers c ON c."rootId" = a.id
      WHERE a.id IN (${Prisma.join(ids)})
    `;
  }

  async create(createAlbumDto: CreateAlbumRequest, user: TokenPayload) {
    const photoIds = uniqueIds(createAlbumDto.photoIds);
    const parentId = createAlbumDto.parentId ?? null;
    const parent = parentId ? await this.findAccessibleAlbumOrThrow(parentId, user, 'edit') : null;
    const groupId = await this.groupAccess.resolveGroupId(user, createAlbumDto.groupId ?? parent?.groupId);

    if (parent && parent.groupId !== groupId) {
      throw Err.BadRequest('api.albumsGroupMismatch');
    }

    await this.ensureEditablePhotos(photoIds, user, groupId);

    const createdAlbum = await this.prisma.album.create({
      data: {
        name: createAlbumDto.name,
        ownerId: user.sub,
        groupId,
        parentId,
        media: photoIds.length ? { connect: connectIds(photoIds) } : undefined,
      },
      select: { id: true },
    });

    await this.refreshAlbums([createdAlbum.id]);
    return this.findOne(createdAlbum.id, user);
  }

  async changePhotos(id: string, ids: string[], action: 'connect' | 'disconnect', user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    const photoIds = uniqueIds(ids);
    await this.ensureEditablePhotos(photoIds, user, album.groupId);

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

    if (action === 'disconnect') return this.findOne(album.id, user);
    const placement = await this.albumMembership(album.id, album.groupId, photoIds);
    if (!placement) throw Err.NotFound('api.albumsErrorNotFound');
    return placement;
  }

  private async albumMembership(
    id: string,
    groupId: string,
    photoIds: string[]
  ): Promise<AlbumPlacementResponse | null> {
    const album = await this.prisma.album.findFirst({
      where: { id, groupId, deletedAt: null },
      select: {
        id: true,
        media: { where: { id: { in: photoIds }, groupId, deletedAt: null }, select: { id: true } },
      },
    });
    return album ? { id, groupId, deletedAt: null, photoIds: album.media.map((media) => media.id) } : null;
  }

  async syncMembership(id: string, photoIds: string[], user: TokenPayload): Promise<SyncAlbumMembershipResponse> {
    const groupId = await this.groupAccess.resolveGroupId(user);
    const album = await this.albumMembership(id, groupId, photoIds);
    return { available: Boolean(album), photoIds: album?.photoIds ?? [] };
  }

  async findAll(query: FindAlbumsRequest, user: TokenPayload): Promise<AlbumSummary[]> {
    if (query.parentId) {
      await this.findAccessibleAlbumOrThrow(query.parentId, user, 'read');
    }

    const albums = await this.prisma.album.findMany({
      where: {
        group: this.groupAccess.accessibleGroupFilter(user),
        groupId: query.groupId || undefined,
        parentId: query.parentId,
        deletedAt: query.trash ? { not: null } : null,
      },
      orderBy: query.trash
        ? [{ deletedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }]
        : [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      select: {
        ...ALBUM_SEARCH_SELECT,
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

    const group = this.groupAccess.accessibleGroupFilter(user);
    const matchingAlbums = await this.prisma.album.findMany({
      where: {
        group,
        groupId: query.groupId || undefined,
        deletedAt: null,
        name: { contains: searchQuery, mode: 'insensitive' },
      },
      orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      take: query.limit ?? 50,
      select: ALBUM_SEARCH_SELECT,
    });

    const albumsById = new Map(matchingAlbums.map((album) => [album.id, album]));
    const unseenParentIds = (albums: typeof matchingAlbums) =>
      albums.flatMap((album) => (album.parentId && !albumsById.has(album.parentId) ? [album.parentId] : []));
    let parentIds = unseenParentIds(matchingAlbums);

    while (parentIds.length > 0) {
      const parentAlbums = await this.prisma.album.findMany({
        where: {
          id: { in: parentIds },
          group,
          deletedAt: null,
        },
        select: ALBUM_SEARCH_SELECT,
      });

      if (!parentAlbums.length) {
        break;
      }

      parentAlbums.forEach((album) => albumsById.set(album.id, album));
      parentIds = unseenParentIds(parentAlbums);
    }

    return matchingAlbums.map((album) => ({ ...album, path: buildAlbumPath(albumsById, album.id) }));
  }

  async findOne(id: string, user: TokenPayload) {
    await this.findAccessibleAlbumOrThrow(id, user, 'read');
    return this.albumResponse(id);
  }

  private async albumResponse(id: string): Promise<AlbumResponse> {
    const result = await this.prisma.album.findUnique({ where: { id }, select: ALBUM_RESPONSE_SELECT });
    if (!result) throw Err.NotFound('api.albumsErrorNotFound');
    const { group, subalbums, media, ...album } = result;
    return {
      ...album,
      groupName: group.name,
      subalbumIds: subalbums.map(({ id }) => id),
      photoIds: media.map(({ id }) => id),
      photoCount: media.length,
      subalbumCount: subalbums.length,
    };
  }

  async update(id: string, { photoIds, parentId, name }: UpdateAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    if (parentId) {
      const parent = await this.findAccessibleAlbumOrThrow(parentId, user, 'edit');
      if (parent.groupId !== album.groupId) throw Err.BadRequest('api.albumsGroupMismatch');
      await this.ensureNoCycle(id, parentId);
    }
    const ids = photoIds === undefined ? undefined : uniqueIds(photoIds);
    if (ids) await this.ensureEditablePhotos(ids, user, album.groupId);

    await this.prisma.album.update({
      where: { id },
      data: { name, parentId, media: ids ? { set: connectIds(ids) } : undefined },
    });

    const previousParent = parentId !== undefined && parentId !== album.parentId ? album.parentId : null;
    await this.refreshAlbums(previousParent ? [id, previousParent] : [id]);
    return this.findOne(id, user);
  }

  async remove(id: string, dto: DeleteAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit');
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (dto.childAction === 'move-to-parent') {
        await tx.album.updateMany({
          where: { parentId: id, groupId: album.groupId, deletedAt: null },
          data: { parentId: album.parentId },
        });
      } else if (dto.childAction === 'delete-recursively') {
        // Detach only the albums changed by this statement, never the photos themselves.
        await tx.$executeRaw`
          ${albumDescendants(id, album.groupId)}, removed AS (
            UPDATE "Album" SET "deletedAt" = ${deletedAt}, "updatedAt" = ${deletedAt}
            WHERE id IN (SELECT id FROM descendants) AND id <> ${id}
            RETURNING id
          )
          DELETE FROM "_AlbumToMedia" WHERE "A" IN (SELECT id FROM removed)`;
      }
      await tx.album.update({ where: { id }, data: { deletedAt, media: { set: [] } } });
    });
    if (album.parentId) await this.refreshAlbums([album.parentId]);
    return this.albumResponse(id);
  }

  async removeAllTrashed(user: TokenPayload, groupIds?: string[]): Promise<AlbumBulkActionResponse> {
    const groups = uniqueIds(groupIds);
    const where: Prisma.AlbumWhereInput = {
      group: this.groupAccess.accessibleGroupFilter(user, 'admin'),
      groupId: groups.length ? { in: groups } : undefined,
      deletedAt: { not: null },
    };
    const albums = await this.prisma.album.findMany({
      where,
      select: { id: true },
    });
    const albumIds = albums.map((album) => album.id);

    const count = albumIds.length
      ? (await this.prisma.album.deleteMany({ where: { id: { in: albumIds }, ...where } })).count
      : 0;

    return {
      action: 'delete-permanently',
      albumIds,
      scope: 'all',
      status: 'success',
      count,
    };
  }

  // Both callers supply groups already checked for edit access. Walk up once to collect
  // deleted ancestors, then pass the nearest surviving parent down each branch.
  restoreTrashed(groupIds: string[], ids: string[] | 'all', cutoff: Date) {
    return this.prisma.$transaction(async (tx) => {
      const restored = await tx.$queryRaw<{ id: string }[]>`
        WITH RECURSIVE selected AS (
          SELECT id, "parentId", "groupId" FROM "Album"
          WHERE "groupId" = ANY(${groupIds}::text[]) AND "deletedAt" <= ${cutoff}
            ${ids === 'all' ? Prisma.empty : Prisma.sql`AND id = ANY(${ids}::text[])`}
          ORDER BY id FOR UPDATE
        ), branch AS (
          SELECT * FROM selected
          UNION
          SELECT p.id, p."parentId", p."groupId" FROM "Album" p
          JOIN branch c ON p.id = c."parentId" AND p."groupId" = c."groupId"
          WHERE p."deletedAt" IS NOT NULL
        ), placement AS (
          SELECT b.id, b."groupId", p.id AS parent FROM branch b
          LEFT JOIN "Album" p ON p.id = b."parentId" AND p."groupId" = b."groupId"
          WHERE p."deletedAt" IS NULL
          UNION ALL
          SELECT c.id, c."groupId", COALESCE(s.id, p.parent) FROM placement p
          JOIN branch c ON c."parentId" = p.id AND c."groupId" = p."groupId"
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

  async restore(id: string, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, 'edit', 'deleted');
    await this.restoreTrashed([album.groupId], [id], album.deletedAt!);
    return this.findOne(album.id, user);
  }
}
