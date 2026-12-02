import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { GroupAccessLevel, type TokenPayload } from '@repo/shared';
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
  ownerId: string;
  groupIds: string[];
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
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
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
    if (resource.groupIds.length === 0) {
      if (resource.ownerId === user.sub || this.hasServerWideAccess(user)) {
        return GroupAccess.owner;
      }

      throw Err.Unauthorized('api.groups.accessDenied');
    }

    let forbidden = false;
    for (const groupId of resource.groupIds) {
      try {
        const result = await this.assert(user, groupId, required);
        return result.access;
      } catch (error) {
        if (error instanceof ForbiddenException) {
          forbidden = true;
          continue;
        }
        if (error instanceof UnauthorizedException) {
          continue;
        }
        throw error;
      }
    }

    throw forbidden ? Err.Forbidden('api.groups.accessDenied') : Err.Unauthorized('api.groups.accessDenied');
  }

  async findAccessibleGroupIds(user: TokenPayload, required: GroupAccessRequirement = GroupAccess.read) {
    if (this.hasServerWideAccess(user)) {
      return this.prisma.group.findMany({ select: { id: true } });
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
        OR: [
          { ownerId: user.sub },
          ...(memberAccess.length ? [{ members: { some: { userId: user.sub, access: { in: memberAccess } } } }] : []),
        ],
      },
      select: { id: true },
    });
  }
}
