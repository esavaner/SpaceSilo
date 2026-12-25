import { Injectable } from '@nestjs/common';
import {
  hasGroupAccess,
  uniqueIds,
  effectiveGroupAccess,
  hasServerWideAccess,
  type GroupAccessRequirement,
} from '@repo/shared/common';
import { GroupAccessLevel, type TokenPayload } from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';

export type { GroupAccessRequirement };

@Injectable()
export class GroupAccessService {
  constructor(private readonly prisma: PrismaService) {}

  membership(user: TokenPayload) {
    return { where: { userId: user.sub }, select: { access: true } };
  }

  async assert(user: TokenPayload, groupId: string, required: GroupAccessRequirement = 'read') {
    const [access] = await this.assertMany(user, [groupId], required);
    return access;
  }

  async assertMany(user: TokenPayload, groupIds: string[], required: GroupAccessRequirement = 'read') {
    const groups = await this.prisma.group.findMany({
      where: { id: { in: groupIds }, deletedAt: null },
      select: { id: true, ownerId: true, members: this.membership(user) },
    });
    const byId = new Map(groups.map((group) => [group.id, group]));
    return groupIds.map((id) => {
      const group = byId.get(id);
      if (!group) throw Err.NotFound('api.groupsErrorNotFound');
      return this.requireAccess(user, group.ownerId, group.members[0]?.access, required);
    });
  }

  requireAccess(
    user: TokenPayload,
    ownerId: string,
    membership: GroupAccessLevel | undefined,
    required: GroupAccessRequirement = 'read'
  ): GroupAccessRequirement {
    const access = effectiveGroupAccess(user.role, user.sub, ownerId, membership);
    if (!access && required === 'read') throw Err.Unauthorized('api.groupsAccessDenied');
    if (!access || !hasGroupAccess(access, required)) throw Err.Forbidden('api.groupsAccessDenied');
    return access;
  }

  async editablePhotoIds(user: TokenPayload, requested?: string[], albumGroupId?: string) {
    const ids = uniqueIds(requested);
    if (!ids.length) return ids;
    const photos = await this.prisma.media.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { groupId: true },
    });
    if (photos.length !== ids.length) {
      throw Err.BadRequest(albumGroupId ? 'api.albumsPhotosMissing' : 'api.photosPhotosMissing');
    }
    const groups = new Set(photos.map((photo) => photo.groupId));
    if (albumGroupId && (groups.size !== 1 || !groups.has(albumGroupId))) {
      throw Err.BadRequest('api.albumsGroupMismatch');
    }
    await this.assertMany(user, [...groups], 'edit');
    return ids;
  }

  async assertTransfer(user: TokenPayload, groupId: string, destinationGroupId: string) {
    if (groupId === destinationGroupId) {
      await this.assert(user, groupId, 'edit');
      return;
    }
    // Check both ends against the same snapshot of current memberships.
    await this.assertGroupScope(user, [groupId, destinationGroupId], 'edit');
  }

  async assertGroupScope(user: TokenPayload, ids: string[], required: GroupAccessRequirement) {
    const allowed = await this.prisma.group.count({
      where: { id: { in: ids }, ...this.accessibleGroupFilter(user, required) },
    });
    if (allowed !== new Set(ids).size) throw Err.Forbidden('api.groupsAccessDenied');
  }

  async resolveGroupId(user: TokenPayload, groupId?: string) {
    if (groupId) {
      await this.assert(user, groupId, 'edit');
      return groupId;
    }

    const personalGroup = await this.prisma.group.findFirst({
      where: { ownerId: user.sub, personal: true, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!personalGroup) throw Err.NotFound('api.groupsErrorNotFound');
    return personalGroup.id;
  }

  accessibleGroupFilter(user: Pick<TokenPayload, 'role' | 'sub'>, required: GroupAccessRequirement = 'read') {
    const memberAccess = Object.values(GroupAccessLevel).filter((access) => hasGroupAccess(access, required));
    return {
      deletedAt: null,
      ...(!hasServerWideAccess(user.role) && {
        OR: [{ ownerId: user.sub }, { members: { some: { userId: user.sub, access: { in: memberAccess } } } }],
      }),
    };
  }

  async findAccessibleGroupIds(user: TokenPayload, required: GroupAccessRequirement = 'read', requested?: string[]) {
    const groups = await this.prisma.group.findMany({
      where: { ...this.accessibleGroupFilter(user, required), id: requested ? { in: requested } : undefined },
      select: { id: true },
    });
    return groups.map((group) => group.id);
  }
}
