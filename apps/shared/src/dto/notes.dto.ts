import type { Prisma } from '../prisma/generated/client';
import { IsDate, IsHexColor, IsOptional } from 'class-validator';
import type { StorageUsage } from './files.dto';
import {
  NonEmptyString,
  OptionalBoolean,
  OptionalCount,
  OptionalNonEmptyString,
  OptionalString,
  PageSize,
  QueryStrings,
} from './validation';

export type NoteStorageResponse = { active: StorageUsage; trash: StorageUsage };

export class FindNotesRequest {
  @QueryStrings()
  shelfIds?: string[];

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
  shelfId!: string;

  @NonEmptyString()
  content!: string;
}

export class UpdateNoteRequest extends NoteOptions {
  @IsDate()
  updatedAt!: Date;

  @OptionalNonEmptyString()
  shelfId?: string;

  @OptionalNonEmptyString()
  content?: string;
}

export const NOTE_SNAPSHOT_SELECT = {
  id: true,
  shelfId: true,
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
