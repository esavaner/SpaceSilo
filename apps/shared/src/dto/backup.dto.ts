import { MAX_BACKUP_RETENTION } from '../constants/backup';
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
  @Max(MAX_BACKUP_RETENTION)
  daily?: number;

  @OptionalCount()
  @Max(MAX_BACKUP_RETENTION)
  weekly?: number;

  @OptionalCount()
  @Max(MAX_BACKUP_RETENTION)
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

export type BackupSettings = Required<Omit<UpdateBackupRequest, 'publicKey'>>;

export interface BackupResponse extends BackupSettings {
  id: string;
  pairId: string;
  direction: BackupDirection;
  sourceServerLabel: string;
  sourceServerBaseUrl: string;
  sourceServerKey: string;
  destinationServerLabel: string;
  destinationServerBaseUrl: string;
  destinationServerKey: string;
  pending: boolean;
  unlinked: boolean;
  publicKey: string;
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
