import type { GalleryImageResponse } from './gallery.dto';
import { ArrayNotEmpty, IsIn, ValidateIf } from 'class-validator';
import { MAX_TRASH_RETENTION_DAYS } from '../constants/common';
import { NonNegativeInt, PageSize, StrictPositiveInt, StringArray } from './validation';

export class TrashRetention {
  @ValidateIf((_, value) => value !== null)
  @StrictPositiveInt(MAX_TRASH_RETENTION_DAYS)
  days!: number | null;
}

const trashSections = ['photos', 'files', 'notes'] as const;
const trashKinds = ['photo', 'album', 'file', 'note'] as const;
export type TrashSection = (typeof trashSections)[number];
type TrashKind = (typeof trashKinds)[number];

class TrashScope {
  @StringArray()
  @ArrayNotEmpty()
  groupIds!: string[];
}

export class TrashPageRequest extends TrashScope {
  @IsIn(trashSections)
  section!: TrashSection;

  @NonNegativeInt()
  skip!: number;

  @PageSize()
  take?: number;
}

export class TrashActionRequest extends TrashScope {
  @IsIn(trashKinds)
  kind!: TrashKind;

  @IsIn(['restore', 'purge'])
  action!: 'restore' | 'purge';

  @ValidateIf((_, value) => value !== 'all')
  @StringArray()
  @ArrayNotEmpty()
  ids!: string[] | 'all';
}

export type TrashItem = {
  kind: TrashKind;
  groupId: string;
  id: string;
  name: string;
  deletedAt: Date;
  expiresAt?: Date;
  isDirectory: boolean;
  size?: number;
  gallery?: GalleryImageResponse;
};

export type TrashPageResponse = {
  items: TrashItem[];
  counts: { kind: TrashKind; groupId: string; count: number }[];
};
