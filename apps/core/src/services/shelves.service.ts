import { Injectable } from '@nestjs/common';
import { effectiveShelfAccess, hasServerWideAccess } from '@repo/shared/common';
import {
  ShelfMemberRequest,
  AddShelfMembersRequest,
  CreateShelfRequest,
  type ShelfInviteResponse,
  type ShelfListResponse,
  ShelfInviteStatus,
  type ShelfResponse,
  ShelfUserRequest,
  UpdateShelfRequest,
  type Prisma,
  type TokenPayload,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import * as fs from 'fs';
import { Err } from '@/common/api-message';
import { checkFileShelf, createFileShelf } from '@/common/file-operations';
import { resolveStorageShelfPath } from '@/common/shelf-path';
import { randomUUID } from 'node:crypto';
import { FileStorageService } from './file-storage.service';
import { ShelfAccessService } from './shelf-access.service';

const pendingInvite = (inviterId: string, member: ShelfMemberRequest) => ({
  inviterId,
  access: member.access ?? 'read',
  status: ShelfInviteStatus.pending,
  read: false,
});

@Injectable()
export class ShelvesService {
  private readonly profile = { select: { id: true, email: true, name: true, color: true } };

  private readonly options = {
    include: { members: { include: { user: this.profile } } },
  };

  private readonly inviteOptions = {
    include: {
      shelf: { select: { id: true, name: true, ownerId: true, personal: true, color: true } },
      inviter: this.profile,
    },
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly shelfAccess: ShelfAccessService,
    private readonly usage: FileStorageService
  ) {}

  async findFileInfoShelf(shelfId: string, user: TokenPayload) {
    const shelf = await this.prisma.shelf.findFirst({
      where: { id: shelfId, deletedAt: null },
      select: {
        id: true,
        name: true,
        personal: true,
        owner: { select: { id: true, email: true, name: true } },
        members: this.shelfAccess.membership(user),
      },
    });

    if (!shelf) throw Err.NotFound('api.shelvesErrorNotFound');
    const { members, ...info } = shelf;
    return { ...info, access: this.shelfAccess.requireAccess(user, info.owner.id, members[0]?.access) };
  }

  private async validateInvitees(
    members: ShelfMemberRequest[],
    ownerId: string,
    { personal, shelfId }: { personal?: boolean; shelfId?: string }
  ) {
    if (!members.length) return;
    const ids = members.map((member) => member.userId);
    if (new Set(ids).size !== ids.length || ids.includes(ownerId)) {
      throw Err.BadRequest('api.shelvesMembersInvalid');
    }
    if (personal) throw Err.BadRequest('api.shelvesPersonalMembersForbidden');

    const [users, existing] = await Promise.all([
      this.prisma.user.count({ where: { id: { in: ids }, deletedAt: null, disabledAt: null } }),
      shelfId ? this.prisma.shelfMember.count({ where: { shelfId, userId: { in: ids } } }) : 0,
    ]);
    if (users !== ids.length || existing) throw Err.BadRequest('api.shelvesMembersInvalid');
  }

  async create(dto: CreateShelfRequest, caller: TokenPayload, userId = caller.sub): Promise<ShelfResponse> {
    const id = dto.id ?? randomUUID();
    const filesExist = checkFileShelf(id);
    const storage = resolveStorageShelfPath(id);
    const members = dto.members ?? [];
    await this.validateInvitees(members, userId, { personal: dto.personal });

    const existingShelf = await this.prisma.shelf.findUnique({ where: { id } });

    // A custom ID must not give an ordinary account ownership of unassigned data on disk.
    if (existingShelf || (!hasServerWideAccess(caller.role) && (filesExist || fs.existsSync(storage)))) {
      throw Err.Forbidden('api.shelvesDuplicateId');
    }

    const shelf = await this.prisma.shelf.create({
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

    createFileShelf(id);
    fs.mkdirSync(resolveStorageShelfPath(id), { recursive: true });

    return shelf;
  }

  async findAll(user: TokenPayload) {
    if (!hasServerWideAccess(user.role)) {
      throw Err.Unauthorized('api.shelvesResourceAccessDenied');
    }
    return this.list(user, { deletedAt: null });
  }

  async findUserShelves(user: TokenPayload) {
    return this.list(user, {
      deletedAt: null,
      OR: [{ members: { some: { userId: user.sub } } }, { ownerId: user.sub }],
    });
  }

  private async list(user: TokenPayload, where: Prisma.ShelfWhereInput): Promise<ShelfListResponse[]> {
    const shelves = await this.prisma.shelf.findMany({
      where,
      select: {
        id: true,
        name: true,
        ownerId: true,
        personal: true,
        color: true,
        members: this.shelfAccess.membership(user),
        _count: { select: { members: true } },
      },
    });
    return shelves.flatMap(({ members, _count, ...shelf }) => {
      const access = effectiveShelfAccess(user.role, user.sub, shelf.ownerId, members[0]?.access);
      return access ? [{ ...shelf, access, memberCount: _count.members }] : [];
    });
  }

  async findOne(id: string, user: TokenPayload): Promise<ShelfResponse> {
    const shelf = await this.prisma.shelf.findFirst({
      where: { id, deletedAt: null },
      ...this.options,
    });

    if (!shelf) throw Err.NotFound('api.shelvesErrorNotFound');
    this.shelfAccess.requireAccess(
      user,
      shelf.ownerId,
      shelf.members.find((member) => member.userId === user.sub)?.access
    );
    return shelf;
  }

  private async sharedShelfOwner(id: string, db: Prisma.TransactionClient) {
    const shelf = await db.shelf.findFirst({
      where: { id, deletedAt: null },
      select: { ownerId: true, personal: true },
    });
    if (!shelf) throw Err.NotFound('api.shelvesErrorNotFound');
    if (shelf.personal) throw Err.Forbidden('api.shelvesPersonalMembersForbidden');
    return shelf.ownerId;
  }

  async addMembers(id: string, dto: AddShelfMembersRequest, user: TokenPayload): Promise<ShelfResponse> {
    await this.shelfAccess.assert(user, id, 'admin');
    const ownerId = await this.sharedShelfOwner(id, this.prisma);
    await this.validateInvitees(dto.members, ownerId, { shelfId: id });

    await this.prisma.$transaction(async (tx) => {
      for (const member of dto.members) {
        const invite = pendingInvite(user.sub, member);
        await tx.shelfInvite.upsert({
          where: { shelfId_inviteeId: { shelfId: id, inviteeId: member.userId } },
          create: { shelfId: id, inviteeId: member.userId, ...invite },
          update: { ...invite, createdAt: new Date() },
        });
      }
    });

    return this.prisma.shelf.findUniqueOrThrow({ where: { id }, ...this.options });
  }

  removeMember(id: string, dto: ShelfUserRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: { delete: { shelfId_userId: { shelfId: id, userId: dto.userId } } },
    });
  }

  async update(id: string, dto: UpdateShelfRequest, user: TokenPayload) {
    await this.shelfAccess.assert(user, id, 'owner');
    if (dto.personal) {
      const [memberCount, pendingInviteCount] = await Promise.all([
        this.prisma.shelfMember.count({ where: { shelfId: id } }),
        this.prisma.shelfInvite.count({ where: { shelfId: id, status: ShelfInviteStatus.pending } }),
      ]);
      if (memberCount > 0 || pendingInviteCount > 0) {
        throw Err.BadRequest('api.shelvesPersonalMembersForbidden');
      }
      // Ownership may have changed while checking members and invites.
      await this.shelfAccess.assert(user, id, 'owner');
    }
    return this.prisma.shelf.update({ where: { id }, data: dto, ...this.options });
  }

  updateMember(id: string, dto: ShelfMemberRequest, user: TokenPayload) {
    return this.updateAsAdmin(id, user, {
      members: {
        update: {
          where: { shelfId_userId: { shelfId: id, userId: dto.userId } },
          data: { access: dto.access },
        },
      },
    });
  }

  async remove(id: string, user: TokenPayload): Promise<ShelfResponse> {
    await this.shelfAccess.assert(user, id, 'owner');

    const shelf = await this.prisma.shelf.delete({
      where: { id },
      ...this.options,
    });
    this.usage.change(id);
    return shelf;
  }

  findInvites(user: TokenPayload) {
    return this.prisma.shelfInvite.findMany({
      where: {
        inviteeId: user.sub,
        status: ShelfInviteStatus.pending,
        shelf: { deletedAt: null, personal: false },
      },
      orderBy: { createdAt: 'desc' },
      ...this.inviteOptions,
    });
  }

  respondToInvite(
    id: string,
    user: TokenPayload,
    status: typeof ShelfInviteStatus.accepted | typeof ShelfInviteStatus.declined
  ): Promise<ShelfInviteResponse> {
    const where = { id, inviteeId: user.sub, status: ShelfInviteStatus.pending };
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.shelfInvite.findFirst({
        where: { ...where, shelf: { deletedAt: null } },
        select: {
          shelfId: true,
          inviteeId: true,
          access: true,
          shelf: { select: { personal: true } },
        },
      });
      if (!invite) {
        throw Err.NotFound('api.shelvesInviteErrorNotFound');
      }
      if (status === ShelfInviteStatus.accepted && invite.shelf.personal) {
        throw Err.Forbidden('api.shelvesPersonalMembersForbidden');
      }

      const claimed = await tx.shelfInvite.updateMany({
        where,
        data: { status },
      });
      if (claimed.count !== 1) {
        throw Err.NotFound('api.shelvesInviteErrorNotFound');
      }

      if (status === ShelfInviteStatus.accepted) {
        const member = { shelfId: invite.shelfId, userId: invite.inviteeId };
        await tx.shelfMember.upsert({
          where: { shelfId_userId: member },
          create: { ...member, access: invite.access },
          update: { access: invite.access },
        });
      }

      return tx.shelfInvite.findUniqueOrThrow({ where: { id }, ...this.inviteOptions });
    });
  }

  leave(id: string, user: TokenPayload): Promise<ShelfResponse> {
    return this.prisma.$transaction(async (tx) => {
      const shelf = await tx.shelf.findFirst({
        where: { id, deletedAt: null },
        select: { id: true, ownerId: true },
      });
      if (!shelf) {
        throw Err.NotFound('api.shelvesErrorNotFound');
      }
      if (shelf.ownerId === user.sub) {
        throw Err.Forbidden('api.shelvesOwnerCannotLeave');
      }

      const removed = await tx.shelfMember.deleteMany({ where: { shelfId: id, userId: user.sub } });
      if (removed.count !== 1) {
        throw Err.Forbidden('api.shelvesAccessDenied');
      }

      return tx.shelf.findUniqueOrThrow({ where: { id }, ...this.options });
    });
  }

  async transferOwnership(id: string, dto: ShelfUserRequest, user: TokenPayload): Promise<ShelfResponse> {
    await this.shelfAccess.assert(user, id, 'owner');

    return this.prisma.$transaction(async (tx) => {
      const ownerId = await this.sharedShelfOwner(id, tx);
      const where = { shelfId_userId: { shelfId: id, userId: dto.userId } };
      const target = await tx.shelfMember.findUnique({
        where,
        select: { user: { select: { deletedAt: true, disabledAt: true } } },
      });
      if (!target || target.user.deletedAt || target.user.disabledAt) {
        throw Err.BadRequest('api.shelvesMembersInvalid');
      }

      await tx.shelfMember.delete({ where });
      await tx.shelfMember.upsert({
        where: { shelfId_userId: { shelfId: id, userId: ownerId } },
        create: { shelfId: id, userId: ownerId, access: 'admin' },
        update: { access: 'admin' },
      });
      return tx.shelf.update({ where: { id }, data: { ownerId: dto.userId }, ...this.options });
    });
  }

  private async updateAsAdmin(id: string, user: TokenPayload, data: Prisma.ShelfUpdateInput): Promise<ShelfResponse> {
    await this.shelfAccess.assert(user, id, 'admin');
    return this.prisma.shelf.update({ where: { id }, data, ...this.options });
  }
}
