import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsISO8601,
  IsObject,
  IsOptional,
  MaxLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ShareKind } from '../prisma/generated/enums';
import type { getGuestPreview } from '../constants/mime';
import { NonEmptyString, NonNegativeInt, OptionalCount, OptionalString } from './validation';

export class ShareSettingsRequest {
  // When editing, omit an unchanged setting or send null to remove it.
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;

  @IsOptional()
  @NonEmptyString()
  @MaxLength(72)
  password?: string | null;
}

export class ShareTargetRequest {
  @IsEnum(ShareKind)
  kind!: ShareKind;

  // Group-relative Files path, Gallery media ID or album ID.
  @NonEmptyString()
  @MaxLength(4096)
  target!: string;
}

export class CreateShareRequest extends ShareSettingsRequest {
  @NonEmptyString()
  groupId!: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ShareTargetRequest)
  items!: ShareTargetRequest[];
}

export class UpdateShareRequest extends ShareSettingsRequest {
  @NonNegativeInt()
  revision!: number;
}

export class OpenShareRequest {
  @Matches(/^[\w-]{43}$/)
  secret!: string;

  @OptionalString()
  @MaxLength(72)
  password?: string;
}

export class ShareItemRequest {
  @OptionalString()
  @MaxLength(4120)
  item?: string;
}

export class BrowseShareRequest extends ShareItemRequest {
  @OptionalCount()
  skip?: number;
}

export type ShareLinkResponse = {
  groupId: string;
  items: { kind: ShareKind; name: string }[];
  id: string;
  groupName: string;
  passwordProtected: boolean;
  revision: number;
  views: number;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
};

export type ShareUrlResponse = { path: string };

export type GuestItem = {
  name: string;
  item: string;
  kind: ShareKind;
  preview: 'folder' | ReturnType<typeof getGuestPreview>;
};

export type GuestPage = {
  name: string | null;
  collection: boolean;
  items: GuestItem[];
  hasMore: boolean;
};
