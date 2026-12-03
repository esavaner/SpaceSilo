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

type GroupResource = {
  groupId: string;
};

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
      throw Err.NotFound('api.groups.Err.NotFound');
    }

    if (this.hasServerWideAccess(user) || group.ownerId === user.sub) {
      return { id: group.id, ownerId: group.ownerId, access: GroupAccess.owner };
    }

    const access = group.members[0]?.access;
    if (!access) {
      throw required === GroupAccess.read
        ? Err.Unauthorized('api.groups.accessDenied')
        : Err.Forbidden('api.groups.accessDenied');
    }

    if (ACCESS_RANK[access] < ACCESS_RANK[required]) {
      throw Err.Forbidden('api.groups.accessDenied');
    }

    return { id: group.id, ownerId: group.ownerId, access };
  }

  async assertResource(
    user: TokenPayload,
    resource: GroupResource,
    required: GroupAccessRequirement = GroupAccess.read
  ) {
    return (await this.assert(user, resource.groupId, required)).access;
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
      throw Err.NotFound('api.groups.Err.NotFound');
    }

    await this.assert(user, personalGroup.id, required);
    return personalGroup.id;
  }

  async findAccessibleGroupIds(user: TokenPayload, required: GroupAccessRequirement = GroupAccess.read) {
    if (this.hasServerWideAccess(user)) {
      return this.prisma.group.findMany({ where: { deletedAt: null }, select: { id: true } });
    }

    const memberAccess =
      required === GroupAccess.owner
        ? []
        : required === GroupAccess.admin
          ? [GroupAccessLevel.admin]
          : required === GroupAccess.edit
            ? [GroupAccessLevel.edit, GroupAccessLevel.admin]
            : [GroupAccessLevel.read, GroupAccessLevel.edit, GroupAccessLevel.admin];

    return this.prisma.group.findMany({
      where: {
        deletedAt: null,
        OR: [
          { ownerId: user.sub },
          ...(memberAccess.length ? [{ members: { some: { userId: user.sub, access: { in: memberAccess } } } }] : []),
        ],
      },
      select: { id: true },
    });
  }
}
