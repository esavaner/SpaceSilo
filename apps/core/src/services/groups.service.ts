import { Injectable } from '@nestjs/common';
import {
  AddGroupMemberRequest,
  AddGroupMembersRequest,
  CreateGroupRequest,
  GroupResponse,
  RemoveGroupMemberRequest,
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

    if (memberIds.length) {
      const count = await this.prisma.user.count({ where: { id: { in: memberIds } } });
      if (count !== memberIds.length) {
        throw Err.BadRequest('api.groups.membersInvalid');
      }
    }

    const existingGroup = await this.prisma.group.findUnique({ where: { id } });

    if (existingGroup) {
      throw Err.Forbidden('api.groups.duplicateId');
    }

    const res = await this.prisma.group.create({
      data: {
        ownerId: userId,
        name: dto.name,
        id,
        personal: dto.personal,
        color: dto.color,
        members: { create: members },
      },
      ...this.options,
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
    return this.updateAsAdmin(id, user, { members: { create: { ...dto } } });
  }

  addMembers(id: string, dto: AddGroupMembersRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, { members: { createMany: { data: dto.members } } });
  }

  removeMember(id: string, dto: RemoveGroupMemberRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: { delete: { groupId_userId: { groupId: id, userId: dto.userId } } },
    });
  }

  update(id: string, dto: UpdateGroupRequest, user: TokenPayload) {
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

  private async updateAsAdmin(id: string, user: TokenPayload, data: Prisma.GroupUpdateInput): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.admin);
    return this.prisma.group.update({ where: { id }, data, ...this.options });
  }
}
