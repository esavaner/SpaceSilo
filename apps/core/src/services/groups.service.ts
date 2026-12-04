import { Injectable } from '@nestjs/common';
import {
  AddGroupMemberRequest,
  AddGroupMembersRequest,
  CreateGroupRequest,
  GroupInviteResponse,
  GroupInviteStatus,
  GroupResponse,
  RemoveGroupMemberRequest,
  TransferGroupOwnershipRequest,
  UpdateGroupRequest,
  UpdateGroupMemberRequest,
  type Prisma,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import * as fs from 'fs';
import { type TokenPayload } from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { resolveGroupPath, resolveStorageGroupPath } from '@/common/group-path';
import { randomUUID } from 'node:crypto';
import { GroupAccess, GroupAccessService } from './group-access.service';

@Injectable()
export class GroupsService {
  private readonly options = {
    include: {
      members: {
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              color: true,
              role: true,
              createdAt: true,
              updatedAt: true,
              settings: true,
            },
          },
        },
      },
    },
  };

  private readonly inviteOptions = {
    include: {
      group: {
        select: {
          id: true,
          name: true,
          ownerId: true,
          personal: true,
          color: true,
        },
      },
      inviter: {
        select: {
          id: true,
          email: true,
          name: true,
          color: true,
        },
      },
    },
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService
  ) {}

  async findFileInfoGroup(groupId: string, user: TokenPayload) {
    const access = await this.groupAccess.assert(user, groupId, GroupAccess.read);
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, deletedAt: null },
      select: {
        id: true,
        name: true,
        personal: true,
        ownerId: true,
        owner: {
          select: { id: true, email: true, name: true },
        },
      },
    });

    if (!group) {
      throw Err.NotFound('api.groups.Err.NotFound');
    }

    return {
      id: group.id,
      name: group.name,
      personal: group.personal,
      owner: group.owner,
      access: access.access,
    };
  }

  private async assertGroupOwner(groupId: string, user: TokenPayload) {
    return this.groupAccess.assert(user, groupId, GroupAccess.owner);
  }

  async create(dto: CreateGroupRequest, userId: string): Promise<GroupResponse> {
    const id = dto.id ?? randomUUID();
    resolveGroupPath(id);
    const members = dto.members ?? [];
    const memberIds = members.map((member) => member.userId);
    if (new Set(memberIds).size !== memberIds.length || memberIds.includes(userId)) {
      throw Err.BadRequest('api.groups.membersInvalid');
    }
    if (dto.personal && memberIds.length) {
      throw Err.BadRequest('api.groups.personalMembersForbidden');
    }

    if (memberIds.length) {
      const count = await this.prisma.user.count({
        where: { id: { in: memberIds }, deletedAt: null, disabledAt: null },
      });
      if (count !== memberIds.length) {
        throw Err.BadRequest('api.groups.membersInvalid');
      }
    }

    const existingGroup = await this.prisma.group.findUnique({ where: { id } });

    if (existingGroup) {
      throw Err.Forbidden('api.groups.duplicateId');
    }

    const res = await this.prisma.$transaction(async (tx) => {
      await tx.group.create({
        data: {
          ownerId: userId,
          name: dto.name,
          id,
          personal: dto.personal,
          color: dto.color,
        },
      });

      for (const member of members) {
        await tx.groupInvite.create({
          data: {
            groupId: id,
            inviterId: userId,
            inviteeId: member.userId,
            access: member.access ?? GroupAccess.read,
            status: GroupInviteStatus.pending,
          },
        });
      }

      return tx.group.findUniqueOrThrow({ where: { id }, ...this.options });
    });

    fs.mkdirSync(resolveGroupPath(id), { recursive: true });
    fs.mkdirSync(resolveStorageGroupPath(id), { recursive: true });

    return res;
  }

  async findAll(user: TokenPayload) {
    if (!this.groupAccess.hasServerWideAccess(user)) {
      throw Err.Unauthorized('api.groups.resourceAccessDenied');
    }
    return await this.prisma.group.findMany({
      where: { deletedAt: null },
      ...this.options,
    });
  }

  async findUserGroups(user: TokenPayload) {
    return await this.prisma.group.findMany({
      where: {
        deletedAt: null,
        OR: [{ members: { some: { userId: user.sub } } }, { ownerId: user.sub }],
      },
      ...this.options,
    });
  }

  async findAccessibleGroupIds(user: TokenPayload): Promise<{ id: string }[]> {
    return this.groupAccess.findAccessibleGroupIds(user);
  }

  async findOne(id: string, user: TokenPayload): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.read);

    const group = await this.prisma.group.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!group) {
      throw Err.NotFound('api.groups.Err.NotFound');
    }

    return group;
  }

  private async updateAsOwner(id: string, user: TokenPayload, data: Prisma.GroupUpdateInput): Promise<GroupResponse> {
    await this.assertGroupOwner(id, user);
    return this.prisma.group.update({ where: { id }, data, ...this.options });
  }

  addMember(id: string, dto: AddGroupMemberRequest, user: TokenPayload) {
    return this.addMembers(id, { members: [dto] }, user);
  }

  async addMembers(id: string, dto: AddGroupMembersRequest, user: TokenPayload): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.admin);
    const group = await this.prisma.group.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, ownerId: true, personal: true },
    });
    if (!group) {
      throw Err.NotFound('api.groups.Err.NotFound');
    }
    if (group.personal) {
      throw Err.Forbidden('api.groups.personalMembersForbidden');
    }

    const memberIds = dto.members.map((member) => member.userId);
    if (new Set(memberIds).size !== memberIds.length || memberIds.includes(group.ownerId)) {
      throw Err.BadRequest('api.groups.membersInvalid');
    }

    if (memberIds.length) {
      const [userCount, memberCount] = await Promise.all([
        this.prisma.user.count({
          where: { id: { in: memberIds }, deletedAt: null, disabledAt: null },
        }),
        this.prisma.groupMember.count({
          where: { groupId: id, userId: { in: memberIds } },
        }),
      ]);
      if (userCount !== memberIds.length || memberCount > 0) {
        throw Err.BadRequest('api.groups.membersInvalid');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const member of dto.members) {
        await tx.groupInvite.upsert({
          where: { groupId_inviteeId: { groupId: id, inviteeId: member.userId } },
          create: {
            groupId: id,
            inviterId: user.sub,
            inviteeId: member.userId,
            access: member.access ?? GroupAccess.read,
            status: GroupInviteStatus.pending,
          },
          update: {
            inviterId: user.sub,
            access: member.access ?? GroupAccess.read,
            status: GroupInviteStatus.pending,
            createdAt: new Date(),
          },
        });
      }
    });

    return this.prisma.group.findUniqueOrThrow({ where: { id }, ...this.options });
  }

  removeMember(id: string, dto: RemoveGroupMemberRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: { delete: { groupId_userId: { groupId: id, userId: dto.userId } } },
    });
  }

  async update(id: string, dto: UpdateGroupRequest, user: TokenPayload) {
    if (dto.personal) {
      await this.groupAccess.assert(user, id, GroupAccess.owner);
      const [memberCount, pendingInviteCount] = await Promise.all([
        this.prisma.groupMember.count({ where: { groupId: id } }),
        this.prisma.groupInvite.count({ where: { groupId: id, status: GroupInviteStatus.pending } }),
      ]);
      if (memberCount > 0 || pendingInviteCount > 0) {
        throw Err.BadRequest('api.groups.personalMembersForbidden');
      }
    }
    return this.updateAsOwner(id, user, dto);
  }

  updateMember(id: string, dto: UpdateGroupMemberRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: {
        update: {
          where: { groupId_userId: { groupId: id, userId: dto.userId } },
          data: { access: dto.access },
        },
      },
    });
  }

  async remove(id: string, user: TokenPayload): Promise<GroupResponse> {
    await this.assertGroupOwner(id, user);

    return await this.prisma.group.delete({
      where: { id },
      ...this.options,
    });
  }

  findInvites(user: TokenPayload): Promise<GroupInviteResponse[]> {
    return this.prisma.groupInvite.findMany({
      where: {
        inviteeId: user.sub,
        status: GroupInviteStatus.pending,
        group: { deletedAt: null },
      },
      orderBy: { createdAt: 'desc' },
      ...this.inviteOptions,
    });
  }

  acceptInvite(id: string, user: TokenPayload): Promise<GroupInviteResponse> {
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.groupInvite.findFirst({
        where: {
          id,
          inviteeId: user.sub,
          status: GroupInviteStatus.pending,
          group: { deletedAt: null },
        },
        select: {
          groupId: true,
          inviteeId: true,
          access: true,
          group: { select: { personal: true } },
        },
      });
      if (!invite) {
        throw Err.NotFound('api.groups.inviteErr.NotFound');
      }
      if (invite.group.personal) {
        throw Err.Forbidden('api.groups.personalMembersForbidden');
      }

      const claimed = await tx.groupInvite.updateMany({
        where: { id, inviteeId: user.sub, status: GroupInviteStatus.pending },
        data: { status: GroupInviteStatus.accepted },
      });
      if (claimed.count !== 1) {
        throw Err.NotFound('api.groups.inviteErr.NotFound');
      }

      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId: invite.groupId, userId: invite.inviteeId } },
        create: {
          groupId: invite.groupId,
          userId: invite.inviteeId,
          access: invite.access,
        },
        update: { access: invite.access },
      });

      return tx.groupInvite.findUniqueOrThrow({ where: { id }, ...this.inviteOptions });
    });
  }

  declineInvite(id: string, user: TokenPayload): Promise<GroupInviteResponse> {
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.groupInvite.findFirst({
        where: {
          id,
          inviteeId: user.sub,
          status: GroupInviteStatus.pending,
          group: { deletedAt: null },
        },
        select: { id: true },
      });
      if (!invite) {
        throw Err.NotFound('api.groups.inviteErr.NotFound');
      }

      const updated = await tx.groupInvite.updateMany({
        where: { id, inviteeId: user.sub, status: GroupInviteStatus.pending },
        data: { status: GroupInviteStatus.declined },
      });
      if (updated.count !== 1) {
        throw Err.NotFound('api.groups.inviteErr.NotFound');
      }

      return tx.groupInvite.findUniqueOrThrow({ where: { id }, ...this.inviteOptions });
    });
  }

  leave(id: string, user: TokenPayload): Promise<GroupResponse> {
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.group.findFirst({
        where: { id, deletedAt: null },
        select: { id: true, ownerId: true },
      });
      if (!group) {
        throw Err.NotFound('api.groups.Err.NotFound');
      }
      if (group.ownerId === user.sub) {
        throw Err.Forbidden('api.groups.ownerCannotLeave');
      }

      const removed = await tx.groupMember.deleteMany({ where: { groupId: id, userId: user.sub } });
      if (removed.count !== 1) {
        throw Err.Forbidden('api.groups.accessDenied');
      }

      return tx.group.findUniqueOrThrow({ where: { id }, ...this.options });
    });
  }

  async transferOwnership(id: string, dto: TransferGroupOwnershipRequest, user: TokenPayload): Promise<GroupResponse> {
    await this.assertGroupOwner(id, user);

    return this.prisma.$transaction(async (tx) => {
      const group = await tx.group.findFirst({
        where: { id, deletedAt: null },
        select: { id: true, ownerId: true, personal: true },
      });
      if (!group) {
        throw Err.NotFound('api.groups.Err.NotFound');
      }
      if (group.personal) {
        throw Err.Forbidden('api.groups.personalMembersForbidden');
      }

      const target = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId: id, userId: dto.userId } },
        select: { user: { select: { deletedAt: true, disabledAt: true } } },
      });
      if (!target || target.user.deletedAt || target.user.disabledAt) {
        throw Err.BadRequest('api.groups.membersInvalid');
      }

      await tx.groupMember.delete({
        where: { groupId_userId: { groupId: id, userId: dto.userId } },
      });
      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId: id, userId: group.ownerId } },
        create: { groupId: id, userId: group.ownerId, access: GroupAccess.admin },
        update: { access: GroupAccess.admin },
      });
      await tx.group.update({
        where: { id },
        data: { ownerId: dto.userId },
      });

      return tx.group.findUniqueOrThrow({ where: { id }, ...this.options });
    });
  }

  private async updateAsAdmin(id: string, user: TokenPayload, data: Prisma.GroupUpdateInput): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.admin);
    return this.prisma.group.update({ where: { id }, data, ...this.options });
  }
}
