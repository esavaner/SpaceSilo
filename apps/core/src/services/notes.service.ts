import { Injectable } from '@nestjs/common';
import {
  type CreateNoteRequest,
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
    const note = await this.prisma.note.findUnique({
      where: { id: noteId },
      select: NOTE_RESPONSE_SELECT,
    });

    if (!note) {
      throw Err.NotFound('api.notesErrorNotFound');
    }

    await this.groupAccess.assert(user, note.groupId, access);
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

  async findAll(user: TokenPayload): Promise<NoteResponse[]> {
    const groupIds = await this.groupAccess.findAccessibleGroupIds(user);
    return this.prisma.note.findMany({
      where: { groupId: { in: groupIds } },
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findOne(id: string, user: TokenPayload): Promise<NoteResponse> {
    return this.getNoteAccess(id, user);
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
      where: { id, updatedAt },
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

    const updated = await this.prisma.note.findUnique({
      where: { id },
      select: NOTE_RESPONSE_SELECT,
    });
    if (!updated) throw Err.NotFound('api.notesErrorNotFound');
    return updated;
  }

  async remove(id: string, user: TokenPayload): Promise<NoteResponse> {
    await this.getNoteAccess(id, user, GroupAccess.admin);

    return this.prisma.note.delete({
      where: { id },
      select: NOTE_RESPONSE_SELECT,
    });
  }
}
