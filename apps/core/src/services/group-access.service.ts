import { Injectable } from '@nestjs/common';
import { GroupAccessLevel, type TokenPayload } from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';

export const GroupAccess = {
  read: GroupAccessLevel.read,
  edit: GroupAccessLevel.edit,
  admin: GroupAccessLevel.admin,
  owner: 'owner',
} as const;

export type GroupAccessRequirement = (typeof GroupAccess)[keyof typeof GroupAccess];

const ACCESS_RANK: Record<GroupAccessRequirement, number> = {
  [GroupAccess.read]: 1,
  [GroupAccess.edit]: 2,
  [GroupAccess.admin]: 3,
  [GroupAccess.owner]: 4,
};

@Injectable()
export class GroupAccessService {
  constructor(private readonly prisma: PrismaService) {}

  hasServerWideAccess(user: TokenPayload) {
    return user.role === 'owner' || user.role === 'admin';
  }

  async assert(user: TokenPayload, groupId: string, required: GroupAccessRequirement = GroupAccess.read) {
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, deletedAt: null },
      select: {
        id: true,
        ownerId: true,
        members: {
          where: { userId: user.sub },
          select: { access: true },
        },
      },
    });

    if (!group) {
      throw Err.NotFound('api.groupsErrorNotFound');
    }

    if (this.hasServerWideAccess(user) || group.ownerId === user.sub) {
      return { id: group.id, ownerId: group.ownerId, access: GroupAccess.owner };
    }

    const access = group.members[0]?.access;
    if (!access) {
      throw required === GroupAccess.read
        ? Err.Unauthorized('api.groupsAccessDenied')
        : Err.Forbidden('api.groupsAccessDenied');
    }

    if (ACCESS_RANK[access] < ACCESS_RANK[required]) {
      throw Err.Forbidden('api.groupsAccessDenied');
    }

    return { id: group.id, ownerId: group.ownerId, access };
  }

  async assertTransfer(user: TokenPayload, groupId: string, destinationGroupId: string) {
    if (groupId === destinationGroupId) {
      await this.assert(user, groupId, GroupAccess.edit);
      return;
    }
    // Check both ends against the same snapshot of current memberships.
    const editable = await this.prisma.group.count({
      where: { id: { in: [groupId, destinationGroupId] }, ...this.accessibleGroupFilter(user, GroupAccess.edit) },
    });
    if (editable !== 2) throw Err.Forbidden('api.groupsAccessDenied');
  }

  async resolveGroupId(
    user: TokenPayload,
    groupId: string | undefined,
    required: GroupAccessRequirement = GroupAccess.edit
  ) {
    if (groupId) {
      await this.assert(user, groupId, required);
      return groupId;
    }

    const personalGroup = await this.prisma.group.findFirst({
      where: { ownerId: user.sub, personal: true, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!personalGroup) {
      throw Err.NotFound('api.groupsErrorNotFound');
    }

    await this.assert(user, personalGroup.id, required);
    return personalGroup.id;
  }

  async scope(user: TokenPayload, required: GroupAccessRequirement) {
    return this.hasServerWideAccess(user) ? {} : { groupId: { in: await this.findAccessibleGroupIds(user, required) } };
  }

  accessibleGroupFilter(user: TokenPayload, required: GroupAccessRequirement = GroupAccess.read) {
    const memberAccess = Object.values(GroupAccessLevel).filter(
      (access) => ACCESS_RANK[access] >= ACCESS_RANK[required]
    );
    return {
      deletedAt: null,
      ...(!this.hasServerWideAccess(user) && {
        OR: [{ ownerId: user.sub }, { members: { some: { userId: user.sub, access: { in: memberAccess } } } }],
      }),
    };
  }

  async findAccessibleGroupIds(user: TokenPayload, required: GroupAccessRequirement = GroupAccess.read) {
    const groups = await this.prisma.group.findMany({
      where: this.accessibleGroupFilter(user, required),
      select: { id: true },
    });
    return groups.map((group) => group.id);
  }
}
