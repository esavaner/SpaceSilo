import { Injectable } from '@nestjs/common';
import {
  canManageAccount,
  defaultPasswordRequirements,
  fitsPasswordLimit,
  hasServerWideAccess,
} from '@repo/shared/common';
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
import { ShelvesService } from './shelves.service';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { checkFileShelf, purgeFileShelf } from '@/common/file-operations';
import { resolveStorageShelfPath } from '@/common/shelf-path';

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
    private readonly shelvesService: ShelvesService,
    private readonly prisma: PrismaService
  ) {}

  async hashPassword(password: string) {
    if (!fitsPasswordLimit(password)) throw Err.BadRequest('api.usersPasswordTooLong');
    if (!defaultPasswordRequirements.every((rule) => rule.validate(password))) {
      throw Err.BadRequest('api.usersPasswordWeak');
    }
    return hash(password, 10);
  }

  async create(dto: CreateUserRequest, caller: TokenPayload) {
    const shelfId = dto.shelfId ?? `personal-${randomUUID()}`;
    checkFileShelf(shelfId);
    if (await this.findByEmail(dto.email)) throw Err.Conflict('api.authUserAlreadyExists');
    if (caller.role === 'owner' && dto.role === 'owner') {
      throw Err.Forbidden('api.usersOwnerRoleForbidden');
    }

    const { shelfId: _shelfId, password, role, settings, ...data } = dto;
    const hashedPassword = await this.hashPassword(password);
    const resolvedRole: Role = caller.role === 'owner' ? (role ?? 'user') : 'user';

    const user = await this.prisma.user.create({
      data: {
        ...data,
        password: hashedPassword,
        role: resolvedRole,
        settings: settings === null ? Prisma.DbNull : settings,
      },
      ...this.options,
    });
    await this.shelvesService.create({ id: shelfId, name: 'Personal', personal: true }, caller, user.id);
    return user;
  }

  async findAll() {
    return this.prisma.user.findMany({
      where: { deletedAt: null },
      ...this.options,
    });
  }

  async findOne(id: string, caller: TokenPayload) {
    if (caller.sub !== id && !hasServerWideAccess(caller.role)) {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!user) throw Err.NotFound('api.usersErrorNotFound');

    return user;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
    });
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

  async update(id: string, dto: UpdateUserRequest, caller: TokenPayload) {
    const isSelf = caller.sub === id;
    const { disabled, settings, password, ...data } = dto;
    const { email, role } = data;

    if (caller.role === 'user' && !isSelf) throw Err.Forbidden('api.usersAccessDenied');
    if (caller.role === 'user' && role !== undefined) throw Err.Forbidden('api.usersRoleChangeForbidden');
    if (isSelf && (email !== undefined || password !== undefined)) {
      throw Err.Forbidden('api.usersSelfCredentialsFlowRequired');
    }
    if (isSelf && disabled !== undefined) throw Err.Forbidden('api.usersAccountStateChangeForbidden');
    if (role !== undefined && caller.role !== 'owner') throw Err.Forbidden('api.usersRoleChangeForbidden');
    if (role === 'owner') throw Err.Forbidden('api.usersOwnerRoleForbidden');

    const target = await this.findOne(id, caller);
    if (caller.role === 'admin' && !isSelf && target.role !== 'user') {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    if (target.role === 'owner' && (role !== undefined || disabled !== undefined)) {
      throw Err.Forbidden('api.usersOwnerStateChangeForbidden');
    }

    if (email !== undefined && email !== target.email) {
      const existing = await this.findByEmail(email);
      if (existing && existing.id !== id) throw Err.Conflict('api.authUserAlreadyExists');
    }

    const hashedPassword = password !== undefined ? await this.hashPassword(password) : undefined;
    const shouldRevokeSessions = disabled !== undefined || role !== undefined || hashedPassword !== undefined;

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          ...data,
          password: hashedPassword,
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
    if (!user) throw Err.NotFound('api.usersErrorNotFound');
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
    const target = await this.findOne(id, caller);
    if (target.role === 'owner') {
      throw Err.Forbidden('api.usersOwnerDeleteForbidden');
    }
    if (!canManageAccount(caller.role, target.role)) {
      throw Err.Forbidden('api.usersAccessDenied');
    }

    const personalShelves = await this.prisma.shelf.findMany({
      where: { ownerId: id, personal: true, deletedAt: null },
      select: { id: true },
    });
    const shelvesToDelete =
      dto.personalShelfAction === 'delete'
        ? personalShelves.map(({ id }) => {
            checkFileShelf(id);
            checkFileShelf(id, true);
            return { id, storage: resolveStorageShelfPath(id) };
          })
        : [];
    const deletedAt = new Date();
    const user = await this.prisma.$transaction(async (tx) => {
      const personalShelfIds = personalShelves.map((shelf) => shelf.id);
      if (personalShelfIds.length) {
        const where = { shelfId: { in: personalShelfIds } };
        if (dto.personalShelfAction === 'transfer') {
          await tx.shelf.updateMany({
            where: { id: { in: personalShelfIds } },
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
          await tx.shelfMember.deleteMany({ where });
          await tx.shelf.updateMany({
            where: { id: { in: personalShelfIds } },
            data: { deletedAt, personal: false },
          });
        }
      }

      await tx.shelfMember.deleteMany({ where: { userId: id } });
      const removed = await tx.user.update({
        where: { id },
        data: { disabledAt: deletedAt, deletedAt },
        ...this.options,
      });
      await tx.session.deleteMany({ where: { userId: id } });
      return removed;
    });

    for (const shelf of shelvesToDelete) {
      await purgeFileShelf(shelf.id);
      await rm(shelf.storage, { recursive: true, force: true });
    }
    return user;
  }
}
