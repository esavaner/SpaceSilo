import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/common/prisma.service';
import {
  AddPhotosToAlbumRequest,
  API_PREFIX_PATH,
  compareNewest,
  type AlbumBulkActionResponse,
  type AlbumResponse,
  type AlbumSearchResponse,
  type CreateAlbumRequest,
  type DeleteAlbumRequest,
  type FindAlbumsRequest,
  type GalleryImageResponse,
  Prisma,
  type RemovePhotosFromAlbumRequest,
  type SearchAlbumsRequest,
  type SyncAlbumMembershipResponse,
  type TokenPayload,
  uniqueIds,
  type UpdateAlbumRequest,
} from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';

const connectIds = (ids: string[]) => ids.map((id) => ({ id }));

const MEDIA_ORDER_BY: Prisma.MediaOrderByWithRelationInput[] = [
  { capturedAt: 'desc' },
  { createdAt: 'desc' },
  { id: 'desc' },
];

const ALBUM_RESPONSE_SELECT = {
  id: true,
  name: true,
  capturedAt: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  ownerId: true,
  groupId: true,
  parentId: true,
  media: {
    where: { deletedAt: null },
    select: { id: true },
  },
  subalbums: {
    where: { deletedAt: null },
    select: { id: true },
  },
  group: { select: { id: true, name: true } },
  _count: {
    select: {
      media: { where: { deletedAt: null } },
      subalbums: { where: { deletedAt: null } },
    },
  },
} satisfies Prisma.AlbumSelect;

const GALLERY_ALBUM_SELECT = {
  id: true,
  name: true,
  parentId: true,
  groupId: true,
  capturedAt: true,
  createdAt: true,
  media: {
    where: { deletedAt: null, OR: [{ thumbnailPath: { not: null } }, { derivativeDueAt: { not: null } }] },
    orderBy: MEDIA_ORDER_BY,
    take: 1,
    select: { id: true, derivativeDueAt: true },
  },
  _count: {
    select: {
      media: { where: { deletedAt: null } },
      subalbums: { where: { deletedAt: null } },
    },
  },
  group: { select: { id: true, name: true } },
} satisfies Prisma.AlbumSelect;

const ALBUM_SEARCH_SELECT = {
  id: true,
  name: true,
  parentId: true,
  groupId: true,
} satisfies Prisma.AlbumSelect;

type AlbumResponseRecord = Prisma.AlbumGetPayload<{
  select: typeof ALBUM_RESPONSE_SELECT;
}>;

type GalleryAlbumRecord = Prisma.AlbumGetPayload<{
  select: typeof GALLERY_ALBUM_SELECT;
}> & {
  // Newest eligible photo in active same-group descendant albums; used when the album has no direct cover.
  fallbackCover?: { id: string; derivativeDueAt: Date | null };
};

type AlbumSearchRecord = Prisma.AlbumGetPayload<{
  select: typeof ALBUM_SEARCH_SELECT;
}>;

@Injectable()
export class AlbumService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService
  ) {}

  private mapAlbumResponse(album: AlbumResponseRecord): AlbumResponse {
    return {
      id: album.id,
      name: album.name,
      capturedAt: album.capturedAt,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
      deletedAt: album.deletedAt,
      ownerId: album.ownerId,
      groupId: album.groupId,
      groupName: album.group.name,
      parentId: album.parentId,
      subalbumIds: album.subalbums.map((subalbum) => subalbum.id),
      photoIds: album.media.map((media) => media.id),
      photoCount: album._count.media,
      subalbumCount: album._count.subalbums,
    };
  }

  toGalleryItemResponse(album: GalleryAlbumRecord): GalleryImageResponse {
    const cover = album.media[0] ?? album.fallbackCover;

    return {
      id: album.id,
      type: 'album',
      name: album.name,
      groupId: album.groupId,
      groupName: album.group.name,
      thumbnailPath:
        cover && !cover.derivativeDueAt ? `${API_PREFIX_PATH}/gallery/photo/${cover.id}/thumbnail` : undefined,
      thumbnailPending: Boolean(cover?.derivativeDueAt),
      capturedAt: album.capturedAt,
      createdAt: album.createdAt,
      parentAlbumId: album.parentId,
      photoCount: album._count.media,
      subalbumCount: album._count.subalbums,
    };
  }

  private async findAccessibleAlbumOrThrow(
    id: string,
    user: TokenPayload,
    required: GroupAccessRequirement,
    state: 'active' | 'deleted' = 'active'
  ) {
    const album = await this.prisma.album.findUnique({
      where: { id },
      select: {
        id: true,
        parentId: true,
        capturedAt: true,
        ownerId: true,
        groupId: true,
        deletedAt: true,
      },
    });

    if (!album) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    await this.groupAccess.assertResource(user, { groupId: album.groupId }, required);

    if ((state === 'active' && album.deletedAt) || (state === 'deleted' && !album.deletedAt)) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    return album;
  }

  private async ensureNoCycle(albumId: string, parentId: string | null | undefined) {
    if (!parentId) {
      return;
    }

    if (parentId === albumId) {
      throw Err.BadRequest('api.albumsSelfParent');
    }

    let currentParentId: string | null | undefined = parentId;

    while (currentParentId) {
      if (currentParentId === albumId) {
        throw Err.BadRequest('api.albumsCycle');
      }

      const album: { parentId: string | null } | null = await this.prisma.album.findFirst({
        where: { id: currentParentId },
        select: { parentId: true },
      });

      if (!album) {
        throw Err.NotFound('api.albumsParentErrorNotFound');
      }

      currentParentId = album.parentId;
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
      select: {
        id: true,
        groupId: true,
      },
    });

    if (photos.length !== photoIds.length) {
      throw Err.BadRequest('api.albumsPhotosMissing');
    }
    if (photos.some((photo) => photo.groupId !== groupId)) {
      throw Err.BadRequest('api.albumsGroupMismatch');
    }

    await Promise.all(
      photos.map((photo) => this.groupAccess.assertResource(user, { groupId: photo.groupId }, GroupAccess.edit))
    );
  }

  async refreshAlbumCapturedAtCascade(startAlbumId?: string | null) {
    let currentAlbumId = startAlbumId;

    while (currentAlbumId) {
      const currentAlbum = await this.prisma.album.findUnique({
        where: { id: currentAlbumId },
        select: { id: true, parentId: true, capturedAt: true },
      });

      if (!currentAlbum) {
        break;
      }

      const [latestPhoto, latestSubalbum] = await Promise.all([
        this.prisma.media.findFirst({
          where: {
            deletedAt: null,
            albums: {
              some: { id: currentAlbum.id },
            },
          },
          orderBy: MEDIA_ORDER_BY,
          select: { capturedAt: true },
        }),
        this.prisma.album.aggregate({
          where: { parentId: currentAlbum.id, deletedAt: null },
          _max: { capturedAt: true },
        }),
      ]);

      const dates = [latestPhoto?.capturedAt, latestSubalbum._max.capturedAt].filter((date): date is Date => !!date);
      const nextCapturedAt = dates.length ? new Date(Math.max(...dates.map(Number))) : null;
      const currentTime = currentAlbum.capturedAt?.getTime() ?? null;
      const nextTime = nextCapturedAt?.getTime() ?? null;

      if (currentTime !== nextTime) {
        await this.prisma.album.update({
          where: { id: currentAlbum.id },
          data: { capturedAt: nextCapturedAt },
        });
      }

      currentAlbumId = currentAlbum.parentId;
    }
  }

  async findIdsForMedia(mediaIds: string[]) {
    const ids = uniqueIds(mediaIds);
    if (!ids.length) {
      return [];
    }

    const albums = await this.prisma.album.findMany({
      where: { deletedAt: null, media: { some: { id: { in: ids } } } },
      select: { id: true },
    });

    return albums.map((album) => album.id);
  }

  async refreshAlbums(albumIds: string[]) {
    for (const albumId of uniqueIds(albumIds)) {
      await this.refreshAlbumCapturedAtCascade(albumId);
    }
  }

  async refreshCapturedAtForMedia(mediaIds: string[]) {
    await this.refreshAlbums(await this.findIdsForMedia(mediaIds));
  }

  async findDescendantIds(albumId: string, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(albumId, user, GroupAccess.read);
    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);

    const descendants: string[] = [];
    let parentIds = [albumId];
    const seenIds = new Set(parentIds);

    while (parentIds.length > 0) {
      const children = await this.prisma.album.findMany({
        where: {
          ...accessScope,
          parentId: { in: parentIds },
          groupId: album.groupId,
          deletedAt: null,
        },
        select: { id: true },
      });

      const unseenChildren = children.filter((child) => {
        if (seenIds.has(child.id)) {
          return false;
        }
        seenIds.add(child.id);
        return true;
      });
      if (!unseenChildren.length) {
        break;
      }

      parentIds = unseenChildren.map((child) => child.id);
      descendants.push(...parentIds);
    }

    return descendants;
  }

  // One recursive query resolves fallback covers for all requested roots: the newest eligible photo
  // (active, same group, thumbnail ready or pending) reachable through active descendant albums.
  private async findDescendantCovers(rootIds: string[]) {
    if (!rootIds.length) {
      return new Map<string, GalleryAlbumRecord['fallbackCover']>();
    }

    const rows = await this.prisma.$queryRaw<Array<{ rootId: string; id: string; derivativeDueAt: Date | null }>>`
      WITH RECURSIVE album_tree AS (
        SELECT a."id" AS "rootId", a."id", a."groupId"
        FROM "Album" a
        WHERE a."id" IN (${Prisma.join(rootIds)})
        UNION
        SELECT t."rootId", child."id", child."groupId"
        FROM "Album" child
        JOIN album_tree t ON child."parentId" = t."id"
        WHERE child."deletedAt" IS NULL AND child."groupId" = t."groupId"
      )
      SELECT DISTINCT ON (t."rootId") t."rootId", m."id", m."derivativeDueAt"
      FROM album_tree t
      JOIN "_AlbumToMedia" am ON am."A" = t."id"
      JOIN "Media" m ON m."id" = am."B"
      WHERE m."deletedAt" IS NULL
        AND (m."thumbnailPath" IS NOT NULL OR m."derivativeDueAt" IS NOT NULL)
        AND m."groupId" = t."groupId"
      ORDER BY t."rootId", m."capturedAt" DESC, m."createdAt" DESC, m."id" DESC
    `;

    return new Map(rows.map((row) => [row.rootId, row]));
  }

  async findGalleryAlbums({
    user,
    parentId,
    take,
    itemIds,
    groupIds,
    excludedGroupIds,
  }: {
    user: TokenPayload;
    parentId?: string | null;
    take: number;
    itemIds?: string[];
    groupIds?: string[];
    excludedGroupIds?: string[];
  }) {
    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);
    const albums = await this.prisma.album.findMany({
      where: {
        AND: [
          accessScope,
          { deletedAt: null, parentId: parentId ?? null },
          ...(itemIds ? [{ id: { in: itemIds } }] : []),
          ...(groupIds?.length ? [{ groupId: { in: groupIds } }] : []),
          ...(excludedGroupIds?.length ? [{ groupId: { notIn: excludedGroupIds } }] : []),
        ],
      },
      select: GALLERY_ALBUM_SELECT,
    });

    const pagedAlbums = albums.sort(compareNewest).slice(0, take);
    const fallbackCovers = await this.findDescendantCovers(
      pagedAlbums.filter((album) => !album.media.length).map((album) => album.id)
    );

    return pagedAlbums.map((album): GalleryAlbumRecord => ({
      ...album,
      fallbackCover: fallbackCovers.get(album.id),
    }));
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

  async addPhotos(id: string, dto: AddPhotosToAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    const photoIds = uniqueIds(dto.photoIds);
    await this.ensureEditablePhotos(photoIds, user, album.groupId);

    if (photoIds.length) {
      await this.prisma.album.update({
        where: { id: album.id },
        data: { media: { connect: connectIds(photoIds) } },
      });

      await this.refreshAlbumCapturedAtCascade(album.id);
    }

    return this.findOne(album.id, user);
  }

  async removePhotos(id: string, dto: RemovePhotosFromAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    const photoIds = uniqueIds(dto.photoIds);
    await this.ensureEditablePhotos(photoIds, user, album.groupId);
    const connectedPhotoIds = photoIds.length
      ? (
          await this.prisma.album.findUniqueOrThrow({
            where: { id: album.id },
            select: { media: { where: { id: { in: photoIds } }, select: { id: true } } },
          })
        ).media.map((photo) => photo.id)
      : [];

    if (connectedPhotoIds.length) {
      await this.prisma.album.update({
        where: { id: album.id },
        data: { media: { disconnect: connectIds(connectedPhotoIds) } },
      });

      await this.refreshAlbumCapturedAtCascade(album.id);
    }

    return this.findOne(album.id, user);
  }

  async syncMembership(id: string, photoIds: string[], user: TokenPayload): Promise<SyncAlbumMembershipResponse> {
    const groupId = await this.groupAccess.resolveGroupId(user, undefined, GroupAccess.edit);
    const album = await this.prisma.album.findFirst({
      where: { id, groupId, deletedAt: null },
      select: {
        id: true,
        ...(photoIds.length
          ? { media: { where: { id: { in: photoIds }, groupId, deletedAt: null }, select: { id: true } } }
          : {}),
      },
    });
    return { available: Boolean(album), photoIds: album?.media?.map((media) => media.id) ?? [] };
  }

  async findAll(query: FindAlbumsRequest, user: TokenPayload) {
    if (query.parentId) {
      await this.findAccessibleAlbumOrThrow(query.parentId, user, GroupAccess.read);
    }

    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);
    const albums = await this.prisma.album.findMany({
      where: {
        AND: [
          accessScope,
          {
            deletedAt: query.trash ? { not: null } : null,
            ...(query.parentId !== undefined ? { parentId: query.parentId ?? null } : {}),
          },
          ...(query.groupId ? [{ groupId: query.groupId }] : []),
        ],
      },
      orderBy: query.trash
        ? [{ deletedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }]
        : [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      select: ALBUM_RESPONSE_SELECT,
    });

    return albums.map((album) => this.mapAlbumResponse(album));
  }

  async search(query: SearchAlbumsRequest, user: TokenPayload): Promise<AlbumSearchResponse[]> {
    const searchQuery = query.query.trim();
    if (!searchQuery) {
      return [];
    }

    const accessScope = await this.groupAccess.scope(user, GroupAccess.read);
    const matchingAlbums = await this.prisma.album.findMany({
      where: {
        AND: [
          accessScope,
          {
            deletedAt: null,
            name: { contains: searchQuery, mode: 'insensitive' },
          },
          ...(query.groupId ? [{ groupId: query.groupId }] : []),
        ],
      },
      orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }, { name: 'asc' }],
      take: query.limit ?? 50,
      select: ALBUM_SEARCH_SELECT,
    });

    const albumsById = new Map<string, AlbumSearchRecord>(matchingAlbums.map((album) => [album.id, album]));
    const unseenParentIds = (albums: AlbumSearchRecord[]) =>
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

    return matchingAlbums.map((album) => {
      const path = [];
      const visitedIds = new Set<string>();
      let currentAlbum: AlbumSearchRecord | undefined = album;

      while (currentAlbum && !visitedIds.has(currentAlbum.id)) {
        path.push({ id: currentAlbum.id, name: currentAlbum.name });
        visitedIds.add(currentAlbum.id);
        currentAlbum = currentAlbum.parentId ? albumsById.get(currentAlbum.parentId) : undefined;
      }

      return {
        id: album.id,
        name: album.name,
        groupId: album.groupId,
        parentId: album.parentId,
        path: path.reverse(),
      };
    });
  }

  async findOne(id: string, user: TokenPayload) {
    await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.read);
    const album = await this.prisma.album.findUnique({
      where: { id },
      select: ALBUM_RESPONSE_SELECT,
    });

    if (!album) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    return this.mapAlbumResponse(album);
  }

  async update(id: string, updateAlbumDto: UpdateAlbumRequest, user: TokenPayload) {
    const existingAlbum = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    const photoIds = updateAlbumDto.photoIds !== undefined ? uniqueIds(updateAlbumDto.photoIds) : undefined;
    const nextParentId =
      updateAlbumDto.parentId === undefined ? existingAlbum.parentId : (updateAlbumDto.parentId ?? null);

    if (updateAlbumDto.parentId !== undefined) {
      if (nextParentId) {
        const parent = await this.findAccessibleAlbumOrThrow(nextParentId, user, GroupAccess.edit);
        if (parent.groupId !== existingAlbum.groupId) {
          throw Err.BadRequest('api.albumsGroupMismatch');
        }
      }

      await this.ensureNoCycle(existingAlbum.id, nextParentId);
    }

    if (photoIds) {
      await this.ensureEditablePhotos(photoIds, user, existingAlbum.groupId);
    }

    await this.prisma.album.update({
      where: { id: existingAlbum.id },
      data: {
        ...(updateAlbumDto.name !== undefined ? { name: updateAlbumDto.name } : {}),
        ...(updateAlbumDto.parentId !== undefined ? { parentId: nextParentId } : {}),
        ...(photoIds !== undefined ? { media: { set: connectIds(photoIds) } } : {}),
      },
    });

    await this.refreshAlbumCapturedAtCascade(existingAlbum.id);

    if (updateAlbumDto.parentId !== undefined && existingAlbum.parentId && existingAlbum.parentId !== nextParentId) {
      await this.refreshAlbumCapturedAtCascade(existingAlbum.parentId);
    }

    return this.findOne(existingAlbum.id, user);
  }

  async remove(id: string, dto: DeleteAlbumRequest, user: TokenPayload) {
    const album = await this.findAccessibleAlbumOrThrow(id, user, GroupAccess.edit);
    const descendantIds = dto.childAction === 'delete-recursively' ? await this.findDescendantIds(album.id, user) : [];
    const deletedIds = [album.id, ...descendantIds];
    const deletedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
      if (dto.childAction === 'move-to-parent') {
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

    const deletedAlbum = await this.prisma.album.findUnique({
      where: { id: album.id },
      select: ALBUM_RESPONSE_SELECT,
    });
    if (!deletedAlbum) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    return this.mapAlbumResponse(deletedAlbum);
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

    if (!albumIds.length) {
      return {
        action: 'delete-permanently',
        albumIds: [],
        scope: 'all',
        status: 'success',
        count: 0,
      };
    }

    const { count } = await this.prisma.album.deleteMany({
      where: { id: { in: albumIds }, ...where },
    });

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
