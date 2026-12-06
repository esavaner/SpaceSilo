import { Injectable } from '@nestjs/common';
import {
  type CreateNoteRequest,
  type NoteResponse,
  type TokenPayload,
  type UpdateNoteRequest,
  type Prisma,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';
import { GroupAccess, GroupAccessService, type GroupAccessRequirement } from './group-access.service';

const NOTE_RESPONSE_SELECT = {
  id: true,
  groupId: true,
  ownerId: true,
  title: true,
  content: true,
  color: true,
  pinned: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.NoteSelect;

type NoteRecord = Prisma.NoteGetPayload<{
  select: typeof NOTE_RESPONSE_SELECT;
}>;

@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService
  ) {}

  private normalizeTitle(title?: string | null) {
    const normalized = title?.trim();
    return normalized ? normalized : null;
  }

  private normalizeContent(content?: string | null) {
    const normalized = content?.trim();
    if (!normalized) {
      throw Err.BadRequest('api.notes.contentRequired');
    }

    return normalized;
  }

  private async getNoteAccess(
    noteId: string,
    user: TokenPayload,
    access: GroupAccessRequirement = GroupAccess.read
  ): Promise<NoteRecord> {
    const note = await this.prisma.note.findUnique({
      where: { id: noteId },
      select: NOTE_RESPONSE_SELECT,
    });

    if (!note) {
      throw Err.NotFound('api.notes.Err.NotFound');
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
        title: this.normalizeTitle(createNoteDto.title),
        content: this.normalizeContent(createNoteDto.content),
        color: createNoteDto.color ?? null,
        pinned: createNoteDto.pinned ?? false,
      },
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findAll(user: TokenPayload): Promise<NoteResponse[]> {
    const groups = await this.groupAccess.findAccessibleGroupIds(user);
    return this.prisma.note.findMany({
      where: { groupId: { in: groups.map((group) => group.id) } },
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: NOTE_RESPONSE_SELECT,
    });
  }

  async findOne(id: string, user: TokenPayload): Promise<NoteResponse> {
    return this.getNoteAccess(id, user);
  }

  async update(id: string, updateNoteDto: UpdateNoteRequest, user: TokenPayload): Promise<NoteResponse> {
    const note = await this.getNoteAccess(id, user, GroupAccess.edit);

    if (note.updatedAt.getTime() !== updateNoteDto.updatedAt.getTime()) {
      throw Err.Conflict('api.notes.staleUpdate');
    }

    if (
      !updateNoteDto.groupId &&
      updateNoteDto.title === undefined &&
      updateNoteDto.content === undefined &&
      updateNoteDto.color === undefined &&
      updateNoteDto.pinned === undefined
    ) {
      return this.toNoteResponse(note);
    }

    if (updateNoteDto.groupId && updateNoteDto.groupId !== note.groupId) {
      await this.groupAccess.assert(user, updateNoteDto.groupId, GroupAccess.edit);
    }

    const data: Prisma.NoteUncheckedUpdateManyInput = {};

    if (updateNoteDto.groupId) {
      data.groupId = updateNoteDto.groupId;
    }

    if (updateNoteDto.title !== undefined) {
      data.title = this.normalizeTitle(updateNoteDto.title);
    }

    if (updateNoteDto.content !== undefined) {
      data.content = this.normalizeContent(updateNoteDto.content);
    }

    if (updateNoteDto.color !== undefined) {
      data.color = updateNoteDto.color;
    }

    if (updateNoteDto.pinned !== undefined) {
      data.pinned = updateNoteDto.pinned;
    }

    const result = await this.prisma.note.updateMany({
      where: { id, updatedAt: updateNoteDto.updatedAt },
      data,
    });

    if (result.count !== 1) {
      throw Err.Conflict('api.notes.staleUpdate');
    }

    const updated = await this.prisma.note.findUnique({
      where: { id },
      select: NOTE_RESPONSE_SELECT,
    });
    if (!updated) throw Err.NotFound('api.notes.Err.NotFound');
    return updated;
  }

  async remove(id: string, user: TokenPayload): Promise<NoteResponse> {
    await this.getNoteAccess(id, user, GroupAccess.admin);

    return this.prisma.note.delete({
      where: { id },
      select: NOTE_RESPONSE_SELECT,
    });
  }

  private toNoteResponse(note: NoteRecord): NoteResponse {
    return note;
  }
}
