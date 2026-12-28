import { ArrayNotEmpty, IsEnum, IsISO8601, IsObject, IsOptional, MaxLength, Matches } from 'class-validator';
import { ShareKind } from '../prisma/generated/enums';
import { BASE64URL_32_BYTES, MAX_PASSWORD_BYTES } from '../constants/common';
import type { getGuestPreview } from '../constants/mime';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  NonNegativeInt,
  OptionalCount,
  OptionalNonEmptyString,
  OptionalString,
} from './validation';

export class ShareSettingsRequest {
  // When editing, omit an unchanged setting or send null to remove it.
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;

  @OptionalNonEmptyString()
  @MaxLength(MAX_PASSWORD_BYTES)
  password?: string | null;
}

export class ShareTargetRequest {
  @IsEnum(ShareKind)
  kind!: ShareKind;

  // Shelf-relative Files path, Gallery media ID or album ID.
  @NonEmptyString()
  @MaxLength(4096)
  target!: string;

  // The listing version seen when the editor chose this file, folder or photo.
  @IfProvided()
  @NonEmptyString()
  @MaxLength(64)
  version?: string;
}

export class CreateShareRequest extends ShareSettingsRequest {
  @NonEmptyString()
  shelfId!: string;

  @NestedArray(() => ShareTargetRequest)
  @ArrayNotEmpty()
  @IsObject({ each: true })
  items!: ShareTargetRequest[];
}

export class UpdateShareRequest extends ShareSettingsRequest {
  @NonNegativeInt()
  revision!: number;
}

export class OpenShareRequest {
  @Matches(BASE64URL_32_BYTES)
  secret!: string;

  @OptionalString()
  @MaxLength(MAX_PASSWORD_BYTES)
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
  shelfId: string;
  itemCount: number;
  itemKinds: ShareKind[];
  // A short sample in selection order, for the link list and settings.
  items: { kind: ShareKind; name: string }[];
  id: string;
  shelfName: string;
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
