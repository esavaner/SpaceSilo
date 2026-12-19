import { Injectable } from '@nestjs/common';
import { fitsPasswordLimit } from '@repo/shared/common';
import {
  ChangePasswordRequest,
  CreateUserRequest,
  DeleteUserRequest,
  Prisma,
  type Role,
  type TokenPayload,
  UpdateProfileRequest,
  UpdateUserRequest,
} from '@repo/shared/server';
import { compare, hash } from 'bcrypt';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { GroupsService } from './groups.service';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { checkFileGroup, purgeFileGroup } from '@/common/file-operations';
import { resolveStorageGroupPath } from '@/common/group-path';

@Injectable()
export class UsersService {
  private readonly options = {
    select: {
      id: true,
      name: true,
      color: true,
      email: true,
      role: true,
      settings: true,
      createdAt: true,
      updatedAt: true,
      disabledAt: true,
      deletedAt: true,
    },
  };

  constructor(
    private readonly groupsService: GroupsService,
    private readonly prisma: PrismaService
  ) {}

  async hashPassword(password: string) {
    if (!fitsPasswordLimit(password)) throw Err.BadRequest('api.usersPasswordTooLong');
    return hash(password, 10);
  }

  async create(dto: CreateUserRequest, caller?: Pick<TokenPayload, 'role'>) {
    const groupId = dto.groupId ?? `personal-${randomUUID()}`;
    checkFileGroup(groupId);
    const existingUser = await this.findByEmail(dto.email);
    if (existingUser) {
      throw Err.Conflict('api.authUserAlreadyExists');
    }
    if (caller?.role === 'owner' && dto.role === 'owner') {
      throw Err.Forbidden('api.usersOwnerRoleForbidden');
    }

    const { groupId: _groupId, password, role, settings, ...data } = dto;
    const hashedPassword = await this.hashPassword(password);
    const resolvedRole: Role = caller?.role === 'owner' ? (role ?? 'user') : 'user';

    const user = await this.prisma.user.create({
      data: {
        ...data,
        password: hashedPassword,
        role: resolvedRole,
        settings: settings === null ? Prisma.DbNull : settings,
      },
      ...this.options,
    });
    await this.groupsService.create({ id: groupId, name: 'Personal', personal: true }, user.id);
    return user;
  }

  async findAll() {
    return this.prisma.user.findMany({
      where: { deletedAt: null },
      ...this.options,
    });
  }

  async findOne(id: string, caller: TokenPayload) {
    if (caller.sub !== id && caller.role !== 'owner' && caller.role !== 'admin') {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!user) {
      throw Err.NotFound('api.usersErrorNotFound');
    }

    return user;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
    });
  }

  async findMe(caller: TokenPayload) {
    return this.findOne(caller.sub, caller);
  }

  async search(query: string) {
    return this.prisma.user.findMany({
      where: {
        deletedAt: null,
        disabledAt: null,
        OR: [{ name: { contains: query } }, { email: { contains: query } }],
      },
      select: { id: true, name: true, email: true },
    });
  }

  async update(id: string, updateUserDto: UpdateUserRequest, caller: TokenPayload) {
    const isSelf = caller.sub === id;

    if (caller.role === 'user') {
      if (!isSelf) {
        throw Err.Forbidden('api.usersAccessDenied');
      }
      if (updateUserDto.role !== undefined) {
        throw Err.Forbidden('api.usersRoleChangeForbidden');
      }
    }

    if (isSelf && (updateUserDto.email !== undefined || updateUserDto.password !== undefined)) {
      throw Err.Forbidden('api.usersSelfCredentialsFlowRequired');
    }

    if (isSelf && updateUserDto.disabled !== undefined) {
      throw Err.Forbidden('api.usersAccountStateChangeForbidden');
    }

    if (updateUserDto.role !== undefined) {
      if (caller.role !== 'owner') {
        throw Err.Forbidden('api.usersRoleChangeForbidden');
      }
      if (updateUserDto.role === 'owner') {
        throw Err.Forbidden('api.usersOwnerRoleForbidden');
      }
    }

    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true, deletedAt: true },
    });
    if (!target || target.deletedAt) {
      throw Err.NotFound('api.usersErrorNotFound');
    }

    if (caller.role === 'admin' && !isSelf && target.role !== 'user') {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    if (target.role === 'owner' && (updateUserDto.role !== undefined || updateUserDto.disabled !== undefined)) {
      throw Err.Forbidden('api.usersOwnerStateChangeForbidden');
    }

    if (updateUserDto.email !== undefined && updateUserDto.email !== target.email) {
      const existing = await this.findByEmail(updateUserDto.email);
      if (existing && existing.id !== id) {
        throw Err.Conflict('api.authUserAlreadyExists');
      }
    }

    const { disabled, settings, password, ...data } = updateUserDto;
    const hashedPassword = password !== undefined ? await this.hashPassword(password) : undefined;
    const shouldRevokeSessions =
      disabled !== undefined || updateUserDto.role !== undefined || hashedPassword !== undefined;

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          ...data,
          ...(hashedPassword !== undefined ? { password: hashedPassword } : {}),
          ...(disabled !== undefined ? { disabledAt: disabled ? new Date() : null } : {}),
          settings: settings === null ? Prisma.DbNull : settings,
        },
        ...this.options,
      });
      if (shouldRevokeSessions) {
        await tx.session.deleteMany({ where: { userId: id } });
      }
      return user;
    });
  }

  async updateMe(dto: UpdateProfileRequest, caller: TokenPayload) {
    return this.prisma.user.update({
      where: { id: caller.sub },
      data: {
        name: dto.name,
        color: dto.color,
      },
      ...this.options,
    });
  }

  async changePassword(dto: ChangePasswordRequest, caller: TokenPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: caller.sub },
      select: { password: true },
    });
    if (!user) {
      throw Err.NotFound('api.usersErrorNotFound');
    }
    if (!fitsPasswordLimit(dto.currentPassword) || !(await compare(dto.currentPassword, user.password))) {
      throw Err.Forbidden('api.usersCurrentPasswordInvalid');
    }

    const password = await this.hashPassword(dto.newPassword);
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.user.updateMany({
        where: { id: caller.sub, password: user.password, disabledAt: null, deletedAt: null },
        data: { password },
      });
      if (!changed.count) throw Err.Forbidden('api.usersCurrentPasswordInvalid');
      await tx.session.deleteMany({ where: { userId: caller.sub, id: { not: caller.sid } } });
    });
  }

  async remove(id: string, dto: DeleteUserRequest, caller: TokenPayload) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, deletedAt: true },
    });
    if (!target || target.deletedAt) {
      throw Err.NotFound('api.usersErrorNotFound');
    }
    if (target.role === 'owner') {
      throw Err.Forbidden('api.usersOwnerDeleteForbidden');
    }
    if (caller.role !== 'owner' && target.role !== 'user') {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    const personalGroups = await this.prisma.group.findMany({
      where: { ownerId: id, personal: true, deletedAt: null },
      select: { id: true },
    });
    const groupsToDelete =
      dto.personalGroupAction === 'delete'
        ? personalGroups.map(({ id }) => {
            checkFileGroup(id);
            checkFileGroup(id, true);
            return { id, storage: resolveStorageGroupPath(id) };
          })
        : [];
    const deletedAt = new Date();
    const user = await this.prisma.$transaction(async (tx) => {
      const personalGroupIds = personalGroups.map((group) => group.id);
      if (personalGroupIds.length) {
        const where = { groupId: { in: personalGroupIds } };
        if (dto.personalGroupAction === 'transfer') {
          await tx.group.updateMany({
            where: { id: { in: personalGroupIds } },
            data: { ownerId: caller.sub, personal: false },
          });
          const data = { ownerId: caller.sub };
          await tx.media.updateMany({ where, data });
          await tx.album.updateMany({ where, data });
          await tx.note.updateMany({ where, data });
        } else {
          await tx.media.deleteMany({ where });
          await tx.album.deleteMany({ where });
          await tx.note.deleteMany({ where });
          await tx.trashedFile.deleteMany({ where });
          await tx.groupMember.deleteMany({ where });
          await tx.group.updateMany({
            where: { id: { in: personalGroupIds } },
            data: { deletedAt, personal: false },
          });
        }
      }

      await tx.groupMember.deleteMany({ where: { userId: id } });
      const removed = await tx.user.update({
        where: { id },
        data: { disabledAt: deletedAt, deletedAt },
        ...this.options,
      });
      await tx.session.deleteMany({ where: { userId: id } });
      return removed;
    });

    for (const group of groupsToDelete) {
      await purgeFileGroup(group.id);
      await rm(group.storage, { recursive: true, force: true });
    }
    return user;
  }
}
