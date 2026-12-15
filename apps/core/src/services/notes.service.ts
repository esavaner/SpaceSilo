import { Injectable } from '@nestjs/common';
import {
  type CreateNoteRequest,
  type FindNotesRequest,
  type NoteResponse,
  type TokenPayload,
  type UpdateNoteRequest,
  type Prisma,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err, requireText } from '@/common/api-message';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';

export const NOTE_SNAPSHOT_SELECT = {
  id: true,
  groupId: true,
  ownerId: true,
  title: true,
  content: true,
  color: true,
  pinned: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.NoteSelect;

const NOTE_RESPONSE_SELECT = { ...NOTE_SNAPSHOT_SELECT, deletedAt: true };

@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService
  ) {}

  private async getNoteAccess(
    noteId: string,
    user: TokenPayload,
    access: GroupAccessRequirement = GroupAccess.read
  ): Promise<NoteResponse> {
    const note = await this.getNoteOrThrow(noteId);
    await this.groupAccess.assert(user, note.groupId, access);
    return note;
  }

  private async getNoteOrThrow(id: string, source: 'active' | 'trash' = 'active') {
    const note = await this.prisma.note.findUnique({
      where: { id, deletedAt: source === 'trash' ? { not: null } : null },
      select: NOTE_RESPONSE_SELECT,
    });
    if (!note) throw Err.NotFound('api.notesErrorNotFound');
    return note;
  }

  async create(createNoteDto: CreateNoteRequest, user: TokenPayload): Promise<NoteResponse> {
    await this.groupAccess.assert(user, createNoteDto.groupId, GroupAccess.edit);

    return this.prisma.note.create({
      data: {
        ownerId: user.sub,
        groupId: createNoteDto.groupId,
        title: createNoteDto.title?.trim() || null,
        content: requireText(createNoteDto.content, 'api.notesContentRequired'),
        color: createNoteDto.color ?? null,
        pinned: createNoteDto.pinned ?? false,
      },
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findAll(user: TokenPayload, dto: FindNotesRequest): Promise<NoteResponse[]> {
    const accessible = await this.groupAccess.findAccessibleGroupIds(user);
    const groupIds = dto.groupIds?.filter((id) => accessible.includes(id)) ?? accessible;
    const search = dto.query?.trim().replace(/[\\%_]/g, '\\$&');
    const filter = { contains: search, mode: 'insensitive' as const };
    return this.prisma.note.findMany({
      where: {
        deletedAt: null,
        groupId: { in: groupIds },
        ...(search && { OR: [{ title: filter }, { content: filter }, { group: { name: filter } }] }),
      },
      skip: dto.skip,
      take: dto.take ?? 40,
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findOne(id: string, user: TokenPayload): Promise<NoteResponse> {
    return this.getNoteAccess(id, user);
  }

  async findTrashed(id: string, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.getNoteOrThrow(id, 'trash');
    await this.groupAccess.assert(user, note.groupId);
    return note;
  }

  async update(id: string, updateNoteDto: UpdateNoteRequest, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.getNoteAccess(id, user, GroupAccess.edit);

    const { updatedAt, groupId, title, content, color, pinned } = updateNoteDto;
    if (note.updatedAt.getTime() !== updatedAt.getTime()) {
      throw Err.Conflict('api.notesStaleUpdate');
    }
    if (!groupId && title === undefined && content === undefined && color === undefined && pinned === undefined) {
      return note;
    }
    if (groupId && groupId !== note.groupId) {
      await this.groupAccess.assert(user, groupId, GroupAccess.edit);
    }

    const result = await this.prisma.note.updateMany({
      where: { id, updatedAt, deletedAt: null },
      data: {
        groupId: groupId || undefined,
        title: title === undefined ? undefined : title?.trim() || null,
        content: content === undefined ? undefined : requireText(content, 'api.notesContentRequired'),
        color,
        pinned,
      },
    });

    if (result.count !== 1) {
      throw Err.Conflict('api.notesStaleUpdate');
    }

    return this.getNoteOrThrow(id);
  }

  async remove(id: string, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.getNoteAccess(id, user, GroupAccess.edit);
    return this.prisma.note.update({
      where: { id, groupId: note.groupId, deletedAt: null },
      data: { deletedAt: new Date() },
      select: NOTE_RESPONSE_SELECT,
    });
  }
}
