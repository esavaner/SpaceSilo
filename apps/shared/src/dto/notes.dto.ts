import type { Prisma } from '../prisma/generated/client';
import { IsDate, IsHexColor, IsOptional } from 'class-validator';
import {
  NonEmptyString,
  OptionalBoolean,
  OptionalCount,
  OptionalNonEmptyString,
  OptionalString,
  PageSize,
  QueryStrings,
} from './validation';

export class FindNotesRequest {
  @QueryStrings()
  groupIds?: string[];

  @OptionalString()
  query?: string;

  @OptionalCount()
  skip?: number;

  @PageSize()
  take?: number;
}

class NoteOptions {
  @OptionalString()
  title?: string;

  @OptionalBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;
}

export class CreateNoteRequest extends NoteOptions {
  @NonEmptyString()
  groupId!: string;

  @NonEmptyString()
  content!: string;
}

export class UpdateNoteRequest extends NoteOptions {
  @IsDate()
  updatedAt!: Date;

  @OptionalNonEmptyString()
  groupId?: string;

  @OptionalNonEmptyString()
  content?: string;
}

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

export const NOTE_RESPONSE_SELECT = { ...NOTE_SNAPSHOT_SELECT, deletedAt: true };
export type NoteResponse = Prisma.NoteGetPayload<{ select: typeof NOTE_RESPONSE_SELECT }>;
