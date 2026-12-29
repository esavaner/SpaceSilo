import {
  NOTE_PAGE_SIZE,
  type NoteStorageResponse,
  type StorageUsage,
  type ShelfAccessRequirement,
} from '@repo/shared/common';
import { Injectable } from '@nestjs/common';
import {
  type CreateNoteRequest,
  type FindNotesRequest,
  type NoteResponse,
  type TokenPayload,
  type UpdateNoteRequest,
  NOTE_RESPONSE_SELECT,
  Prisma,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err, requireText } from '@/common/api-message';
import { ShelfAccessService } from './shelf-access.service';

@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shelfAccess: ShelfAccessService
  ) {}

  async storage(user: TokenPayload): Promise<NoteStorageResponse> {
    const ids = await this.shelfAccess.findAccessibleShelfIds(user);
    const result = { active: { count: 0, bytes: 0 }, trash: { count: 0, bytes: 0 } };
    if (!ids.length) return result;

    const rows = await this.prisma.$queryRaw<(StorageUsage & { trashed: boolean })[]>`
      SELECT "deletedAt" IS NOT NULL AS trashed, count(*)::int AS count,
        sum(octet_length(coalesce(title, '')) + octet_length(content))::float8 AS bytes
      FROM "Note" WHERE "shelfId" IN (${Prisma.join(ids)})
      GROUP BY trashed`;
    for (const { trashed, count, bytes } of rows) {
      result[trashed ? 'trash' : 'active'] = { count, bytes };
    }
    return result;
  }

  async findOne(
    id: string,
    user: TokenPayload,
    access: ShelfAccessRequirement = 'read',
    source: 'active' | 'trash' = 'active'
  ): Promise<NoteResponse> {
    const note = await this.prisma.note.findUnique({
      where: { id, deletedAt: source === 'trash' ? { not: null } : null },
      select: NOTE_RESPONSE_SELECT,
    });
    if (!note) throw Err.NotFound('api.notesErrorNotFound');
    await this.shelfAccess.assert(user, note.shelfId, access);
    return note;
  }

  async create(
    { shelfId, title, content, color, pinned }: CreateNoteRequest,
    user: TokenPayload
  ): Promise<NoteResponse> {
    await this.shelfAccess.assert(user, shelfId, 'edit');

    return this.prisma.note.create({
      data: {
        ownerId: user.sub,
        shelfId,
        title: title?.trim() || null,
        content: requireText(content, 'api.notesContentRequired'),
        color: color ?? null,
        pinned: pinned ?? false,
      },
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findAll(user: TokenPayload, dto: FindNotesRequest): Promise<NoteResponse[]> {
    const search = dto.query?.trim().replace(/[\\%_]/g, '\\$&');
    const filter = { contains: search, mode: 'insensitive' as const };
    return this.prisma.note.findMany({
      where: {
        deletedAt: null,
        shelf: this.shelfAccess.accessibleShelfFilter(user),
        shelfId: dto.shelfIds ? { in: dto.shelfIds } : undefined,
        ...(search && { OR: [{ title: filter }, { content: filter }, { shelf: { name: filter } }] }),
      },
      skip: dto.skip,
      take: dto.take ?? NOTE_PAGE_SIZE,
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async update(id: string, updateNoteDto: UpdateNoteRequest, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.findOne(id, user, 'edit');

    const { updatedAt, shelfId, title, content, color, pinned } = updateNoteDto;
    if (+note.updatedAt !== +updatedAt) throw Err.Conflict('api.notesStaleUpdate');
    if (!shelfId && title === undefined && content === undefined && color === undefined && pinned === undefined) {
      return note;
    }
    if (shelfId && shelfId !== note.shelfId) await this.shelfAccess.assert(user, shelfId, 'edit');

    const [updated] = await this.prisma.note.updateManyAndReturn({
      where: { id, shelfId: note.shelfId, updatedAt, deletedAt: null },
      data: {
        shelfId: shelfId || undefined,
        title: title === undefined ? undefined : title?.trim() || null,
        content: content === undefined ? undefined : requireText(content, 'api.notesContentRequired'),
        color,
        pinned,
      },
      select: NOTE_RESPONSE_SELECT,
    });
    if (!updated) throw Err.Conflict('api.notesStaleUpdate');
    return updated;
  }

  async remove(id: string, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.findOne(id, user, 'edit');
    return this.prisma.note.update({
      where: { id, shelfId: note.shelfId, deletedAt: null },
      data: { deletedAt: new Date() },
      select: NOTE_RESPONSE_SELECT,
    });
  }
}
