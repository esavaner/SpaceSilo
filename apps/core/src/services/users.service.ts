import { Injectable } from '@nestjs/common';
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
import { compare, genSalt, hash } from 'bcrypt';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { GroupsService } from './groups.service';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { resolveGroupPath, resolveStorageGroupPath } from '@/common/group-path';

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

  private readonly searchOptions = {
    select: {
      id: true,
      name: true,
      email: true,
    },
  };

  constructor(
    private readonly groupsService: GroupsService,
    private readonly prisma: PrismaService
  ) {}

  async hashPassword(password: string) {
    return hash(password, await genSalt());
  }

  async create(dto: CreateUserRequest, caller?: Pick<TokenPayload, 'role'>) {
    const groupId = dto.groupId ?? `personal-${randomUUID()}`;
    resolveGroupPath(groupId);
    const existingUser = await this.findByEmail(dto.email);
    if (existingUser) {
      throw Err.Conflict('api.auth.userAlreadyExists');
    }
    if (caller?.role === 'owner' && dto.role === 'owner') {
      throw Err.Forbidden('api.users.ownerRoleForbidden');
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
    await this.groupsService.create({ id: groupId, name: 'Personal', members: [], personal: true }, user.id);
    return user;
  }

  async findAll() {
    return await this.prisma.user.findMany({
      where: { deletedAt: null },
      ...this.options,
    });
  }

  async findOne(id: string, caller: TokenPayload) {
    if (caller.sub !== id && caller.role !== 'owner' && caller.role !== 'admin') {
      throw Err.Forbidden('api.users.accessDenied');
    }

    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!user) {
      throw Err.NotFound('api.users.Err.NotFound');
    }

    return user;
  }

  async findByEmail(email: string) {
    return await this.prisma.user.findUnique({
      where: { email },
    });
  }

  async findMe(caller: TokenPayload) {
    return this.findOne(caller.sub, caller);
  }

  async search(query: string) {
    return await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        disabledAt: null,
        OR: [
          {
            name: {
              contains: query,
            },
          },
          {
            email: {
              contains: query,
            },
          },
        ],
      },
      ...this.searchOptions,
    });
  }

  async update(id: string, updateUserDto: UpdateUserRequest, caller: TokenPayload) {
    const isSelf = caller.sub === id;

    if (caller.role === 'user') {
      if (!isSelf) {
        throw Err.Forbidden('api.users.accessDenied');
      }
      if (updateUserDto.role !== undefined) {
        throw Err.Forbidden('api.users.roleChangeForbidden');
      }
      if (updateUserDto.email !== undefined || updateUserDto.password !== undefined) {
        throw Err.Forbidden('api.users.selfCredentialsFlowRequired');
      }
      if (updateUserDto.disabled !== undefined) {
        throw Err.Forbidden('api.users.accountStateChangeForbidden');
      }
    }

    if (isSelf && updateUserDto.disabled !== undefined) {
      throw Err.Forbidden('api.users.accountStateChangeForbidden');
    }

    if (updateUserDto.role !== undefined) {
      if (caller.role !== 'owner') {
        throw Err.Forbidden('api.users.roleChangeForbidden');
      }
      if (updateUserDto.role === 'owner') {
        throw Err.Forbidden('api.users.ownerRoleForbidden');
      }
    }

    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true, deletedAt: true },
    });
    if (!target || target.deletedAt) {
      throw Err.NotFound('api.users.Err.NotFound');
    }

    if (caller.role === 'admin' && !isSelf && target.role !== 'user') {
      throw Err.Forbidden('api.users.accessDenied');
    }

    if (target.role === 'owner' && (updateUserDto.role !== undefined || updateUserDto.disabled !== undefined)) {
      throw Err.Forbidden('api.users.ownerStateChangeForbidden');
    }

    if (updateUserDto.email !== undefined && updateUserDto.email !== target.email) {
      const existing = await this.findByEmail(updateUserDto.email);
      if (existing && existing.id !== id) {
        throw Err.Conflict('api.auth.userAlreadyExists');
      }
    }

    const { disabled, settings, password, ...data } = updateUserDto;
    const hashedPassword = password !== undefined ? await this.hashPassword(password) : undefined;
    const shouldRevokeSessions =
      disabled !== undefined || updateUserDto.role !== undefined || hashedPassword !== undefined;

    return await this.prisma.$transaction(async (tx) => {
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
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.color !== undefined ? { color: dto.color } : {}),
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
      throw Err.NotFound('api.users.Err.NotFound');
    }
    if (!(await compare(dto.currentPassword, user.password))) {
      throw Err.Forbidden('api.users.currentPasswordInvalid');
    }

    await this.prisma.user.update({
      where: { id: caller.sub },
      data: { password: await this.hashPassword(dto.newPassword) },
    });
  }

  async remove(id: string, dto: DeleteUserRequest, caller: TokenPayload) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, deletedAt: true },
    });
    if (!target || target.deletedAt) {
      throw Err.NotFound('api.users.Err.NotFound');
    }
    if (target.role === 'owner') {
      throw Err.Forbidden('api.users.ownerDeleteForbidden');
    }
    if (caller.role !== 'owner' && target.role !== 'user') {
      throw Err.Forbidden('api.users.accessDenied');
    }

    const personalGroups = await this.prisma.group.findMany({
      where: { ownerId: id, personal: true, deletedAt: null },
      select: { id: true },
    });
    const pathsToDelete =
      dto.personalGroupAction === 'delete'
        ? personalGroups.flatMap(({ id: groupId }) => [resolveGroupPath(groupId), resolveStorageGroupPath(groupId)])
        : [];
    const deletedAt = new Date();
    const user = await this.prisma.$transaction(async (tx) => {
      const personalGroupIds = personalGroups.map((group) => group.id);
      if (personalGroupIds.length) {
        if (dto.personalGroupAction === 'transfer') {
          await tx.group.updateMany({
            where: { id: { in: personalGroupIds } },
            data: { ownerId: caller.sub, personal: false },
          });
          await tx.media.updateMany({
            where: { groupId: { in: personalGroupIds } },
            data: { ownerId: caller.sub },
          });
          await tx.album.updateMany({
            where: { groupId: { in: personalGroupIds } },
            data: { ownerId: caller.sub },
          });
          await tx.note.updateMany({
            where: { groupId: { in: personalGroupIds } },
            data: { ownerId: caller.sub },
          });
        } else {
          await tx.media.deleteMany({ where: { groupId: { in: personalGroupIds } } });
          await tx.album.deleteMany({ where: { groupId: { in: personalGroupIds } } });
          await tx.note.deleteMany({ where: { groupId: { in: personalGroupIds } } });
          await tx.groupMember.deleteMany({ where: { groupId: { in: personalGroupIds } } });
          await tx.group.updateMany({
            where: { id: { in: personalGroupIds } },
            data: { deletedAt, personal: false },
          });
        }
      }

      await tx.groupMember.deleteMany({ where: { userId: id } });
      await tx.session.deleteMany({ where: { userId: id } });
      return tx.user.update({
        where: { id },
        data: { disabledAt: deletedAt, deletedAt },
        ...this.options,
      });
    });

    await Promise.all(pathsToDelete.map((path) => rm(path, { recursive: true, force: true })));
    return user;
  }
}
