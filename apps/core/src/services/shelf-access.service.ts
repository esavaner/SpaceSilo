import { Injectable } from '@nestjs/common';
import {
  hasShelfAccess,
  uniqueIds,
  effectiveShelfAccess,
  hasServerWideAccess,
  type ShelfAccessRequirement,
} from '@repo/shared/common';
import { ShelfAccessLevel, type TokenPayload } from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';

@Injectable()
export class ShelfAccessService {
  constructor(private readonly prisma: PrismaService) {}

  membership(user: TokenPayload) {
    return { where: { userId: user.sub }, select: { access: true } };
  }

  async assert(user: TokenPayload, shelfId: string, required: ShelfAccessRequirement = 'read') {
    const [access] = await this.assertMany(user, [shelfId], required);
    return access;
  }

  async assertMany(user: TokenPayload, shelfIds: string[], required: ShelfAccessRequirement = 'read') {
    const shelves = await this.prisma.$queryRaw<{ id: string; ownerId: string; access: ShelfAccessLevel | null }[]>`
      SELECT s.id, s."ownerId", m.access
      FROM "Shelf" s LEFT JOIN "ShelfMember" m ON m."shelfId" = s.id AND m."userId" = ${user.sub}
      WHERE s.id = ANY(${shelfIds}::text[]) AND s."deletedAt" IS NULL`;
    const byId = new Map(shelves.map((shelf) => [shelf.id, shelf]));
    return shelfIds.map((id) => {
      const shelf = byId.get(id);
      if (!shelf) throw Err.NotFound('api.shelvesErrorNotFound');
      return this.requireAccess(user, shelf.ownerId, shelf.access ?? undefined, required);
    });
  }

  requireAccess(
    user: TokenPayload,
    ownerId: string,
    membership: ShelfAccessLevel | undefined,
    required: ShelfAccessRequirement = 'read'
  ): ShelfAccessRequirement {
    const access = effectiveShelfAccess(user.role, user.sub, ownerId, membership);
    if (!access && required === 'read') throw Err.Unauthorized('api.shelvesAccessDenied');
    if (!access || !hasShelfAccess(access, required)) throw Err.Forbidden('api.shelvesAccessDenied');
    return access;
  }

  async editablePhotoIds(user: TokenPayload, requested?: string[], albumShelfId?: string) {
    const ids = uniqueIds(requested);
    if (!ids.length) return ids;
    const photos = await this.prisma.media.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { shelfId: true },
    });
    if (photos.length !== ids.length) {
      throw Err.BadRequest(albumShelfId ? 'api.albumsPhotosMissing' : 'api.photosPhotosMissing');
    }
    const shelves = new Set(photos.map((photo) => photo.shelfId));
    if (albumShelfId && (shelves.size !== 1 || !shelves.has(albumShelfId))) {
      throw Err.BadRequest('api.albumsShelfMismatch');
    }
    await this.assertMany(user, [...shelves], 'edit');
    return ids;
  }

  async assertTransfer(user: TokenPayload, shelfId: string, destinationShelfId: string) {
    if (shelfId === destinationShelfId) {
      await this.assert(user, shelfId, 'edit');
      return;
    }
    // Check both ends against the same snapshot of current memberships.
    await this.assertShelfScope(user, [shelfId, destinationShelfId], 'edit');
  }

  async assertShelfScope(user: TokenPayload, ids: string[], required: ShelfAccessRequirement) {
    const allowed = await this.prisma.shelf.count({
      where: { id: { in: ids }, ...this.accessibleShelfFilter(user, required) },
    });
    if (allowed !== new Set(ids).size) throw Err.Forbidden('api.shelvesAccessDenied');
  }

  async resolveShelfId(user: TokenPayload, shelfId?: string) {
    if (shelfId) {
      await this.assert(user, shelfId, 'edit');
      return shelfId;
    }

    const personalShelf = await this.prisma.shelf.findFirst({
      where: { ownerId: user.sub, personal: true, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!personalShelf) throw Err.NotFound('api.shelvesErrorNotFound');
    return personalShelf.id;
  }

  accessibleShelfFilter(user: Pick<TokenPayload, 'role' | 'sub'>, required: ShelfAccessRequirement = 'read') {
    const memberAccess = Object.values(ShelfAccessLevel).filter((access) => hasShelfAccess(access, required));
    return {
      deletedAt: null,
      ...(!hasServerWideAccess(user.role) && {
        OR: [{ ownerId: user.sub }, { members: { some: { userId: user.sub, access: { in: memberAccess } } } }],
      }),
    };
  }

  async findAccessibleShelfIds(user: TokenPayload, required: ShelfAccessRequirement = 'read', requested?: string[]) {
    const shelves = await this.prisma.shelf.findMany({
      where: { ...this.accessibleShelfFilter(user, required), id: requested ? { in: requested } : undefined },
      select: { id: true },
    });
    return shelves.map((shelf) => shelf.id);
  }
}
