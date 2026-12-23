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
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';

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

type AlbumResponseRecord = Prisma.AlbumGetPayload<{ select: typeof ALBUM_RESPONSE_SELECT }>;

type GalleryAlbumRecord = Pick<
  AlbumResponseRecord,
  'id' | 'name' | 'groupId' | 'parentId' | 'createdAt' | 'capturedAt'
> & {
  groupName: string;
  photoCount: number;
  subalbumCount: number;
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

  private mapAlbumResponse({ group, subalbums, media, ...album }: AlbumResponseRecord): AlbumResponse {
    return {
      ...album,
      groupName: group.name,
      subalbumIds: subalbums.map(({ id }) => id),
      photoIds: media.map(({ id }) => id),
      photoCount: media.length,
      subalbumCount: subalbums.length,
    };
  }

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

    if (!album) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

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
    if (!photoIds.length) {
      return;
    }

    const photos = await this.prisma.media.findMany({
      where: {
        id: { in: photoIds },
        deletedAt: null,
      },
      select: { groupId: true },
    });

    if (photos.length !== photoIds.length) {
      throw Err.BadRequest('api.albumsPhotosMissing');
    }
    if (photos.some((photo) => photo.groupId !== groupId)) {
      throw Err.BadRequest('api.albumsGroupMismatch');
    }

    await this.groupAccess.assert(user, groupId, GroupAccess.edit);
  }

  async refreshAlbumCapturedAtCascade(startAlbumId?: string | null, db: Prisma.TransactionClient = this.prisma) {
    let currentAlbumId = startAlbumId;

    while (currentAlbumId) {
      const currentAlbum = await db.album.findUnique({
        where: { id: currentAlbumId },
        select: { id: true, parentId: true, capturedAt: true },
      });

      if (!currentAlbum) {
        break;
      }

      const [latestPhoto, latestSubalbum] = await Promise.all([
        db.media.aggregate({
          where: { deletedAt: null, albums: { some: { id: currentAlbum.id } } },
          _max: { capturedAt: true },
        }),
        db.album.aggregate({
          where: { parentId: currentAlbum.id, deletedAt: null },
          _max: { capturedAt: true },
        }),
      ]);

      const dates = [latestPhoto._max.capturedAt, latestSubalbum._max.capturedAt].filter(
        (date): date is Date => !!date
      );
      const nextCapturedAt = dates.length ? new Date(Math.max(...dates.map(Number))) : null;
      if (currentAlbum.capturedAt?.getTime() !== nextCapturedAt?.getTime()) {
        await db.album.update({
          where: { id: currentAlbum.id },
          data: { capturedAt: nextCapturedAt },
        });
      }

      currentAlbumId = currentAlbum.parentId;
    }
  }

  async findIdsForMedia(mediaIds: string[], db: Prisma.TransactionClient = this.prisma) {
    const ids = uniqueIds(mediaIds);
    if (!ids.length) {
      return [];
    }

    const albums = await db.album.findMany({
      where: { deletedAt: null, media: { some: { id: { in: ids } } } },
      select: { id: true },
    });

    return albums.map((album) => album.id);
  }

  async refreshAlbums(albumIds: string[], db: Prisma.TransactionClient = this.prisma) {
    for (const albumId of uniqueIds(albumIds)) {
      await this.refreshAlbumCapturedAtCascade(albumId, db);
    }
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
    const parent = parentId ? await this.findAccessibleAlbumOrThrow(parentId, user, GroupAccess.edit) : null;
    const groupId = await this.groupAccess.resolveGroupId(
      user,
      createAlbumDto.groupId ?? parent?.groupId,
      GroupAccess.edit
    );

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

    await this.refreshAlbumCapturedAtCascade(createdAlbum.id);
    return this.findOne(createdAlbum.id, user);
  }

  async changePhotos(id: string, ids: string[], action: 'connect' | 'disconnect', user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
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
      await this.refreshAlbumCapturedAtCascade(album.id);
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
        ...(photoIds.length
          ? { media: { where: { id: { in: photoIds }, groupId, deletedAt: null }, select: { id: true } } }
          : {}),
      },
    });
    return album ? { id, groupId, deletedAt: null, photoIds: album.media?.map((media) => media.id) ?? [] } : null;
  }

  async syncMembership(id: string, photoIds: string[], user: TokenPayload): Promise<SyncAlbumMembershipResponse> {
    const groupId = await this.groupAccess.resolveGroupId(user, undefined, GroupAccess.edit);
    const album = await this.albumMembership(id, groupId, photoIds);
    return { available: Boolean(album), photoIds: album?.photoIds ?? [] };
  }

  async findAll(query: FindAlbumsRequest, user: TokenPayload): Promise<AlbumSummary[]> {
    if (query.parentId) {
      await this.findAccessibleAlbumOrThrow(query.parentId, user, GroupAccess.read);
    }

    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);
    const albums = await this.prisma.album.findMany({
      where: {
        AND: accessScope,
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

    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);
    const matchingAlbums = await this.prisma.album.findMany({
      where: {
        AND: accessScope,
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
          ...accessScope,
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
    await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.read);
    return this.albumResponse(id);
  }

  private async albumResponse(id: string) {
    const album = await this.prisma.album.findUnique({
      where: { id },
      select: ALBUM_RESPONSE_SELECT,
    });

    if (!album) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    return this.mapAlbumResponse(album);
  }

  async update(id: string, { photoIds, parentId, name }: UpdateAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    if (parentId) {
      const parent = await this.findAccessibleAlbumOrThrow(parentId, user, GroupAccess.edit);
      if (parent.groupId !== album.groupId) throw Err.BadRequest('api.albumsGroupMismatch');
      await this.ensureNoCycle(id, parentId);
    }
    const ids = photoIds === undefined ? undefined : uniqueIds(photoIds);
    if (ids) await this.ensureEditablePhotos(ids, user, album.groupId);

    await this.prisma.album.update({
      where: { id },
      data: { name, parentId, media: ids ? { set: connectIds(ids) } : undefined },
    });

    await this.refreshAlbumCapturedAtCascade(id);
    if (parentId !== undefined && album.parentId && album.parentId !== parentId) {
      await this.refreshAlbumCapturedAtCascade(album.parentId);
    }
    return this.findOne(id, user);
  }

  async remove(id: string, dto: DeleteAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      const deletedIds = [album.id];
      if (dto.childAction === 'delete-recursively') {
        const descendants = await tx.$queryRaw<{ id: string }[]>`
          ${albumDescendants(album.id, album.groupId)}
          SELECT id FROM descendants WHERE id <> ${album.id}
        `;
        for (const { id } of descendants) deletedIds.push(id);
      } else if (dto.childAction === 'move-to-parent') {
        await tx.album.updateMany({
          where: {
            parentId: album.id,
            groupId: album.groupId,
            deletedAt: null,
          },
          data: { parentId: album.parentId },
        });
      }

      for (const albumId of deletedIds) {
        await tx.album.update({
          where: { id: albumId },
          data: {
            deletedAt,
            media: { set: [] },
          },
        });
      }
    });

    if (album.parentId) {
      await this.refreshAlbumCapturedAtCascade(album.parentId);
    }

    return this.albumResponse(album.id);
  }

  async removeAllTrashed(user: TokenPayload, groupIds?: string[]): Promise<AlbumBulkActionResponse> {
    const accessScope = await this.groupAccess.scope(user, GroupAccess.admin);
    const groups = uniqueIds(groupIds);
    const where: Prisma.AlbumWhereInput = {
      AND: [accessScope, { deletedAt: { not: null } }, ...(groups.length ? [{ groupId: { in: groups } }] : [])],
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

  async restore(id: string, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit, 'deleted');
    let parentId = album.parentId;
    const seenParentIds = new Set([album.id]);

    while (parentId) {
      if (seenParentIds.has(parentId)) {
        parentId = null;
        break;
      }
      seenParentIds.add(parentId);

      const parent = await this.prisma.album.findUnique({
        where: { id: parentId },
        select: {
          id: true,
          parentId: true,
          deletedAt: true,
          groupId: true,
        },
      });

      if (!parent || parent.groupId !== album.groupId) {
        parentId = null;
        break;
      }
      if (!parent.deletedAt) {
        break;
      }

      parentId = parent.parentId;
    }

    await this.prisma.album.update({
      where: { id: album.id },
      data: {
        deletedAt: null,
        parentId,
      },
    });
    await this.refreshAlbumCapturedAtCascade(album.id);

    return this.findOne(album.id, user);
  }
}
