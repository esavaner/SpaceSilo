import { Injectable } from '@nestjs/common';
import { hasGroupOwnerAccess, hasServerWideAccess } from '@repo/shared/common';
import {
  GroupMemberRequest,
  AddGroupMembersRequest,
  CreateGroupRequest,
  type GroupInviteResponse,
  type GroupListResponse,
  GroupInviteStatus,
  type GroupResponse,
  GroupUserRequest,
  UpdateGroupRequest,
  type Prisma,
  type TokenPayload,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import * as fs from 'fs';
import { Err } from '@/common/api-message';
import { checkFileGroup, createFileGroup } from '@/common/file-operations';
import { resolveStorageGroupPath } from '@/common/group-path';
import { randomUUID } from 'node:crypto';
import { FileStorageService } from './file-storage.service';
import { GroupAccess, GroupAccessService } from './group-access.service';

const pendingInvite = (inviterId: string, member: GroupMemberRequest) => ({
  inviterId,
  access: member.access ?? GroupAccess.read,
  status: GroupInviteStatus.pending,
  read: false,
});

@Injectable()
export class GroupsService {
  private readonly profile = { select: { id: true, email: true, name: true, color: true } };

  private readonly options = {
    include: { members: { include: { user: this.profile } } },
  };

  private readonly inviteOptions = {
    include: {
      group: { select: { id: true, name: true, ownerId: true, personal: true, color: true } },
      inviter: this.profile,
    },
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService,
    private readonly usage: FileStorageService
  ) {}

  async findFileInfoGroup(groupId: string, user: TokenPayload) {
    const { access } = await this.groupAccess.assert(user, groupId);
    const group = await this.prisma.group.findFirst({
      where: { id: groupId, deletedAt: null },
      select: {
        id: true,
        name: true,
        personal: true,
        owner: {
          select: { id: true, email: true, name: true },
        },
      },
    });

    if (!group) {
      throw Err.NotFound('api.groupsErrorNotFound');
    }

    return { ...group, access };
  }

  private async validateInvitees(
    members: GroupMemberRequest[],
    ownerId: string,
    { personal, groupId }: { personal?: boolean; groupId?: string }
  ) {
    if (!members.length) return;
    const ids = members.map((member) => member.userId);
    if (new Set(ids).size !== ids.length || ids.includes(ownerId)) {
      throw Err.BadRequest('api.groupsMembersInvalid');
    }
    if (personal) throw Err.BadRequest('api.groupsPersonalMembersForbidden');

    const [users, existing] = await Promise.all([
      this.prisma.user.count({ where: { id: { in: ids }, deletedAt: null, disabledAt: null } }),
      groupId ? this.prisma.groupMember.count({ where: { groupId, userId: { in: ids } } }) : 0,
    ]);
    if (users !== ids.length || existing) throw Err.BadRequest('api.groupsMembersInvalid');
  }

  async create(dto: CreateGroupRequest, caller: TokenPayload, userId = caller.sub): Promise<GroupResponse> {
    const id = dto.id ?? randomUUID();
    const filesExist = checkFileGroup(id);
    const storage = resolveStorageGroupPath(id);
    const members = dto.members ?? [];
    await this.validateInvitees(members, userId, { personal: dto.personal });

    const existingGroup = await this.prisma.group.findUnique({ where: { id } });

    // A custom ID must not give an ordinary account ownership of unassigned data on disk.
    if (existingGroup || (!hasServerWideAccess(caller.role) && (filesExist || fs.existsSync(storage)))) {
      throw Err.Forbidden('api.groupsDuplicateId');
    }

    const group = await this.prisma.group.create({
      data: {
        ownerId: userId,
        name: dto.name,
        id,
        personal: dto.personal,
        color: dto.color,
        invites: { create: members.map((member) => ({ inviteeId: member.userId, ...pendingInvite(userId, member) })) },
      },
      ...this.options,
    });

    createFileGroup(id);
    fs.mkdirSync(resolveStorageGroupPath(id), { recursive: true });

    return group;
  }

  async findAll(user: TokenPayload) {
    if (!hasServerWideAccess(user.role)) {
      throw Err.Unauthorized('api.groupsResourceAccessDenied');
    }
    return this.list(user, { deletedAt: null });
  }

  async findUserGroups(user: TokenPayload) {
    return this.list(user, {
      deletedAt: null,
      OR: [{ members: { some: { userId: user.sub } } }, { ownerId: user.sub }],
    });
  }

  private async list(user: TokenPayload, where: Prisma.GroupWhereInput): Promise<GroupListResponse[]> {
    const groups = await this.prisma.group.findMany({
      where,
      select: {
        id: true,
        name: true,
        ownerId: true,
        personal: true,
        color: true,
        members: { where: { userId: user.sub }, select: { access: true } },
        _count: { select: { members: true } },
      },
    });
    return groups.flatMap(({ members, _count, ...group }) => {
      const access = hasGroupOwnerAccess(user.role, user.sub, group.ownerId) ? GroupAccess.owner : members[0]?.access;
      return access ? [{ ...group, access, memberCount: _count.members }] : [];
    });
  }

  async findOne(id: string, user: TokenPayload): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.read);

    const group = await this.prisma.group.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!group) {
      throw Err.NotFound('api.groupsErrorNotFound');
    }

    return group;
  }

  private async sharedGroupOwner(id: string, db: Prisma.TransactionClient) {
    const group = await db.group.findFirst({
      where: { id, deletedAt: null },
      select: { ownerId: true, personal: true },
    });
    if (!group) throw Err.NotFound('api.groupsErrorNotFound');
    if (group.personal) throw Err.Forbidden('api.groupsPersonalMembersForbidden');
    return group.ownerId;
  }

  addMember(id: string, dto: GroupMemberRequest, user: TokenPayload) {
    return this.addMembers(id, { members: [dto] }, user);
  }

  async addMembers(id: string, dto: AddGroupMembersRequest, user: TokenPayload): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.admin);
    const ownerId = await this.sharedGroupOwner(id, this.prisma);
    await this.validateInvitees(dto.members, ownerId, { groupId: id });

    await this.prisma.$transaction(async (tx) => {
      for (const member of dto.members) {
        const invite = pendingInvite(user.sub, member);
        await tx.groupInvite.upsert({
          where: { groupId_inviteeId: { groupId: id, inviteeId: member.userId } },
          create: { groupId: id, inviteeId: member.userId, ...invite },
          update: { ...invite, createdAt: new Date() },
        });
      }
    });

    return this.prisma.group.findUniqueOrThrow({ where: { id }, ...this.options });
  }

  removeMember(id: string, dto: GroupUserRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: { delete: { groupId_userId: { groupId: id, userId: dto.userId } } },
    });
  }

  async update(id: string, dto: UpdateGroupRequest, user: TokenPayload) {
    await this.groupAccess.assert(user, id, GroupAccess.owner);
    if (dto.personal) {
      const [memberCount, pendingInviteCount] = await Promise.all([
        this.prisma.groupMember.count({ where: { groupId: id } }),
        this.prisma.groupInvite.count({ where: { groupId: id, status: GroupInviteStatus.pending } }),
      ]);
      if (memberCount > 0 || pendingInviteCount > 0) {
        throw Err.BadRequest('api.groupsPersonalMembersForbidden');
      }
      // Ownership may have changed while checking members and invites.
      await this.groupAccess.assert(user, id, GroupAccess.owner);
    }
    return this.prisma.group.update({ where: { id }, data: dto, ...this.options });
  }

  updateMember(id: string, dto: GroupMemberRequest, user: TokenPayload) {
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
    await this.groupAccess.assert(user, id, GroupAccess.owner);

    const group = await this.prisma.group.delete({
      where: { id },
      ...this.options,
    });
    this.usage.change(id);
    return group;
  }

  findInvites(user: TokenPayload) {
    return this.prisma.groupInvite.findMany({
      where: {
        inviteeId: user.sub,
        status: GroupInviteStatus.pending,
        group: { deletedAt: null, personal: false },
      },
      orderBy: { createdAt: 'desc' },
      ...this.inviteOptions,
    });
  }

  acceptInvite(id: string, user: TokenPayload): Promise<GroupInviteResponse> {
    return this.respondToInvite(id, user, GroupInviteStatus.accepted);
  }

  declineInvite(id: string, user: TokenPayload): Promise<GroupInviteResponse> {
    return this.respondToInvite(id, user, GroupInviteStatus.declined);
  }

  private respondToInvite(
    id: string,
    user: TokenPayload,
    status: typeof GroupInviteStatus.accepted | typeof GroupInviteStatus.declined
  ): Promise<GroupInviteResponse> {
    const where = { id, inviteeId: user.sub, status: GroupInviteStatus.pending };
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.groupInvite.findFirst({
        where: { ...where, group: { deletedAt: null } },
        select: {
          groupId: true,
          inviteeId: true,
          access: true,
          group: { select: { personal: true } },
        },
      });
      if (!invite) {
        throw Err.NotFound('api.groupsInviteErrorNotFound');
      }
      if (status === GroupInviteStatus.accepted && invite.group.personal) {
        throw Err.Forbidden('api.groupsPersonalMembersForbidden');
      }

      const claimed = await tx.groupInvite.updateMany({
        where,
        data: { status },
      });
      if (claimed.count !== 1) {
        throw Err.NotFound('api.groupsInviteErrorNotFound');
      }

      if (status === GroupInviteStatus.accepted) {
        const member = { groupId: invite.groupId, userId: invite.inviteeId };
        await tx.groupMember.upsert({
          where: { groupId_userId: member },
          create: { ...member, access: invite.access },
          update: { access: invite.access },
        });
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
        throw Err.NotFound('api.groupsErrorNotFound');
      }
      if (group.ownerId === user.sub) {
        throw Err.Forbidden('api.groupsOwnerCannotLeave');
      }

      const removed = await tx.groupMember.deleteMany({ where: { groupId: id, userId: user.sub } });
      if (removed.count !== 1) {
        throw Err.Forbidden('api.groupsAccessDenied');
      }

      return tx.group.findUniqueOrThrow({ where: { id }, ...this.options });
    });
  }

  async transferOwnership(id: string, dto: GroupUserRequest, user: TokenPayload): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.owner);

    return this.prisma.$transaction(async (tx) => {
      const ownerId = await this.sharedGroupOwner(id, tx);
      const where = { groupId_userId: { groupId: id, userId: dto.userId } };
      const target = await tx.groupMember.findUnique({
        where,
        select: { user: { select: { deletedAt: true, disabledAt: true } } },
      });
      if (!target || target.user.deletedAt || target.user.disabledAt) {
        throw Err.BadRequest('api.groupsMembersInvalid');
      }

      await tx.groupMember.delete({ where });
      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId: id, userId: ownerId } },
        create: { groupId: id, userId: ownerId, access: GroupAccess.admin },
        update: { access: GroupAccess.admin },
      });
      return tx.group.update({ where: { id }, data: { ownerId: dto.userId }, ...this.options });
    });
  }

  private async updateAsAdmin(id: string, user: TokenPayload, data: Prisma.GroupUpdateInput): Promise<GroupResponse> {
    await this.groupAccess.assert(user, id, GroupAccess.admin);
    return this.prisma.group.update({ where: { id }, data, ...this.options });
  }
}
