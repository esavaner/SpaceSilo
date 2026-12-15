import type { ApiMessageKey } from '../constants/api';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUrl, ValidateNested } from 'class-validator';
import { NonEmptyString, NonNegativeInt, OptionalBoolean, OptionalDate, OptionalString } from './validation';

import { BackupDirection } from '../prisma/generated/client';

export class CreateBackupRequest {
  @OptionalString()
  pairId?: string;

  @NonEmptyString()
  pairSecret!: string;

  @NonEmptyString()
  schedule!: string;

  @OptionalBoolean()
  active?: boolean;

  @OptionalBoolean()
  copyPhotos?: boolean;

  @OptionalBoolean()
  copyFiles?: boolean;

  @OptionalBoolean()
  copyNotes?: boolean;

  @NonEmptyString()
  sourceServerLabel!: string;

  @IsUrl({ require_tld: false })
  sourceServerBaseUrl!: string;

  @NonEmptyString()
  sourceServerKey!: string;

  @NonEmptyString()
  destinationServerLabel!: string;

  @IsUrl({ require_tld: false })
  destinationServerBaseUrl!: string;

  @NonEmptyString()
  destinationServerKey!: string;

  @OptionalString()
  destinationPath?: string;

  @OptionalString()
  remoteConfigId?: string;
}

export class UpdateBackupRequest {
  @OptionalString()
  pairSecret?: string;

  @OptionalString()
  schedule?: string;

  @OptionalBoolean()
  active?: boolean;

  @OptionalBoolean()
  copyPhotos?: boolean;

  @OptionalBoolean()
  copyFiles?: boolean;

  @OptionalBoolean()
  copyNotes?: boolean;

  @OptionalString()
  sourceServerLabel?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  sourceServerBaseUrl?: string;

  @OptionalString()
  sourceServerKey?: string;

  @OptionalString()
  destinationServerLabel?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  destinationServerBaseUrl?: string;

  @OptionalString()
  destinationServerKey?: string;

  @OptionalString()
  destinationPath?: string;

  @OptionalString()
  remoteConfigId?: string;
}

export class BackupMediaStatsResponse {
  @NonNegativeInt()
  count!: number;

  @NonNegativeInt()
  sizeBytes!: number;
}

export class BackupStatsResponse {
  @ValidateNested()
  @Type(() => BackupMediaStatsResponse)
  photos!: BackupMediaStatsResponse;

  @ValidateNested()
  @Type(() => BackupMediaStatsResponse)
  files!: BackupMediaStatsResponse;

  @ValidateNested()
  @Type(() => BackupMediaStatsResponse)
  notes!: BackupMediaStatsResponse;

  @NonNegativeInt()
  totalCount!: number;

  @NonNegativeInt()
  totalSizeBytes!: number;
}

export class BackupResponse {
  @IsString()
  id!: string;

  @IsString()
  pairId!: string;

  @IsEnum(BackupDirection)
  direction!: BackupDirection;

  @IsBoolean()
  active!: boolean;

  @IsString()
  schedule!: string;

  @IsBoolean()
  copyPhotos!: boolean;

  @IsBoolean()
  copyFiles!: boolean;

  @IsBoolean()
  copyNotes!: boolean;

  @IsString()
  sourceServerLabel!: string;

  @IsUrl({ require_tld: false })
  sourceServerBaseUrl!: string;

  @IsString()
  sourceServerKey!: string;

  @IsString()
  destinationServerLabel!: string;

  @IsUrl({ require_tld: false })
  destinationServerBaseUrl!: string;

  @IsString()
  destinationServerKey!: string;

  @OptionalString()
  destinationPath?: string | null;

  @OptionalString()
  remoteConfigId?: string | null;

  @NonNegativeInt()
  runCount!: number;

  @IsBoolean()
  running!: boolean;

  @OptionalDate()
  createdAt!: Date;

  @OptionalDate()
  updatedAt!: Date;

  @OptionalDate()
  lastRunAt?: Date | null;

  @OptionalDate()
  lastStartedAt?: Date | null;

  @OptionalDate()
  lastFinishedAt?: Date | null;

  @OptionalDate()
  lastSuccessAt?: Date | null;

  @OptionalDate()
  nextRunAt?: Date | null;

  @OptionalString()
  lastError?: ApiMessageKey | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => BackupStatsResponse)
  stats?: BackupStatsResponse | null;
}
