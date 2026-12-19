import type { ApiMessageKey } from '../constants/api';
import { IsIn, IsString, IsUrl, Max } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalCount, OptionalString } from './validation';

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

  @OptionalCount()
  @Max(365)
  daily?: number;

  @OptionalCount()
  @Max(365)
  weekly?: number;

  @OptionalCount()
  @Max(365)
  monthly?: number;

  @OptionalString()
  publicKey?: string;
}

export class CreateBackupRequest extends BackupOptions {
  @OptionalString()
  pairId?: string;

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
  schedule?: string;
}

export class BrowseBackupRequest {
  @OptionalString()
  snapshot?: string;

  @OptionalString()
  path?: string;

  @OptionalCount()
  offset?: number;
}

export interface BackupBrowseResponse {
  snapshots: { id: string; createdAt: string }[];
  entries: { name: string; directory: boolean; size: number }[];
  nextOffset?: number;
}

export class RestoreBackupRequest {
  @NonEmptyString()
  snapshot!: string;

  @IsString()
  path!: string;

  @IsIn(['merge', 'replace'])
  notes!: 'merge' | 'replace';
}

export interface BackupRestoreResponse {
  restored: number;
  skipped: number;
}

export type BackupMediaStatsResponse = {
  count: number;
  sizeBytes: number;
};

export type BackupStatsResponse = {
  photos: BackupMediaStatsResponse;
  files: BackupMediaStatsResponse;
  notes: BackupMediaStatsResponse;
  totalCount: number;
  totalSizeBytes: number;
};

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
  pending: boolean;
  unlinked: boolean;
  publicKey: string;
  daily: number;
  weekly: number;
  monthly: number;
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
