import type { GalleryImageResponse } from './gallery.dto';
import { ArrayNotEmpty, IsIn, ValidateIf } from 'class-validator';
import {
  MAX_TRASH_RETENTION_DAYS,
  trashActions,
  trashSectionByKind,
  type TrashAction,
  type TrashKind,
  type TrashSection,
} from '../constants/common';
import { NonNegativeInt, PageSize, StrictPositiveInt, StringArray } from './validation';

export type { TrashSection } from '../constants/common';

export class TrashRetention {
  @ValidateIf((_, value) => value !== null)
  @StrictPositiveInt(MAX_TRASH_RETENTION_DAYS)
  days!: number | null;
}

class TrashScope {
  @StringArray()
  @ArrayNotEmpty()
  groupIds!: string[];
}

export class TrashPageRequest extends TrashScope {
  @IsIn(Object.values(trashSectionByKind))
  section!: TrashSection;

  @NonNegativeInt()
  skip!: number;

  @PageSize()
  take?: number;
}

export class TrashActionRequest extends TrashScope {
  @IsIn(Object.keys(trashSectionByKind))
  kind!: TrashKind;

  @IsIn(trashActions)
  action!: TrashAction;

  @ValidateIf((_, value) => value !== 'all')
  @StringArray()
  @ArrayNotEmpty()
  ids!: string[] | 'all';
}

export type TrashActionResponse = { count: number; renamed?: number };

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
