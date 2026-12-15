import type { GalleryImageResponse } from './gallery.dto';
import { ArrayNotEmpty, IsIn, ValidateIf } from 'class-validator';
import { NonNegativeInt, PageSize, StringArray } from './validation';

export type TrashSection = 'photos' | 'files' | 'notes';
export type TrashKind = 'photo' | 'album' | 'file' | 'note';

class TrashScope {
  @StringArray()
  @ArrayNotEmpty()
  groupIds!: string[];
}

export class TrashPageRequest extends TrashScope {
  @IsIn(['photos', 'files', 'notes'])
  section!: TrashSection;

  @NonNegativeInt()
  skip!: number;

  @PageSize()
  take?: number;
}

export class TrashActionRequest extends TrashScope {
  @IsIn(['photo', 'album', 'file', 'note'])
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
  isDirectory: boolean;
  gallery?: GalleryImageResponse;
};

export type TrashPageResponse = {
  items: TrashItem[];
  counts: { kind: TrashKind; groupId: string; count: number }[];
};
