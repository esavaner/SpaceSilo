import type { ApiMessageKey } from '../constants/api';
import { IsOptional, IsUrl } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalString } from './validation';

import type { BackupDirection } from '../prisma/generated/client';

class BackupOptions {
  @OptionalBoolean()
  active?: boolean;

  @OptionalBoolean()
  copyPhotos?: boolean;

  @OptionalBoolean()
  copyFiles?: boolean;

  @OptionalBoolean()
  copyNotes?: boolean;

  @OptionalString()
  destinationPath?: string;

  @OptionalString()
  remoteConfigId?: string;
}

export class CreateBackupRequest extends BackupOptions {
  @OptionalString()
  pairId?: string;

  @NonEmptyString()
  pairSecret!: string;

  @NonEmptyString()
  schedule!: string;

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
}

export class UpdateBackupRequest extends BackupOptions {
  @OptionalString()
  pairSecret?: string;

  @OptionalString()
  schedule?: string;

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
}

export interface BackupMediaStatsResponse {
  count: number;
  sizeBytes: number;
}

export interface BackupStatsResponse {
  photos: BackupMediaStatsResponse;
  files: BackupMediaStatsResponse;
  notes: BackupMediaStatsResponse;
  totalCount: number;
  totalSizeBytes: number;
}

export interface BackupResponse {
  id: string;
  pairId: string;
  direction: BackupDirection;
  active: boolean;
  schedule: string;
  copyPhotos: boolean;
  copyFiles: boolean;
  copyNotes: boolean;
  sourceServerLabel: string;
  sourceServerBaseUrl: string;
  sourceServerKey: string;
  destinationServerLabel: string;
  destinationServerBaseUrl: string;
  destinationServerKey: string;
  destinationPath?: string | null;
  remoteConfigId?: string | null;
  runCount: number;
  running: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastRunAt?: Date | null;
  lastStartedAt?: Date | null;
  lastFinishedAt?: Date | null;
  lastSuccessAt?: Date | null;
  nextRunAt?: Date | null;
  lastError?: ApiMessageKey | null;
  stats?: BackupStatsResponse | null;
}
