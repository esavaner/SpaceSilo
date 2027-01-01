import { MAX_BACKUP_RESERVE_MIB, MAX_BACKUP_RETENTION, type BackupCategory } from '../constants/backup';
import type { ApiMessageKey } from '../constants/api';
import { IsIn, IsString, IsUrl, Max } from 'class-validator';
import {
  NonEmptyString,
  NonNegativeInt,
  OptionalBoolean,
  OptionalCount,
  OptionalString,
  OriginalValue,
} from './validation';

import type { BackupDirection } from '../prisma/generated/client';

class BackupOptions {
  @OptionalBoolean()
  entireLibrary?: boolean;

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

export type BackupSnapshot =
  | { id: string; createdAt: string; damage?: undefined; coverage?: 'complete' | 'partial'; publishedAt?: string }
  | { id: string; createdAt: string | null; damage: 'metadata'; stats: BackupStatsResponse }
  | { id: string; createdAt: string | null; damage: 'manifest' }
  | { id: null; createdAt: null; damage: 'identifier' };

export interface BackupBrowseResponse {
  snapshots: BackupSnapshot[];
  entries: { name: string; directory: boolean; size: number }[];
  nextOffset?: number;
  // Only a local destination listing can confirm deletion.
  revision?: string;
  pendingDeletion?: string | null;
}

export class DeleteBackupDataRequest {
  @NonEmptyString()
  revision!: string;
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

export type BackupStatsResponse = Record<BackupCategory, { count: number; sizeBytes: number }> & {
  totalCount: number;
  totalSizeBytes: number;
};

export type BackupSettings = Required<Omit<UpdateBackupRequest, 'publicKey'>>;

export class UpdateBackupReserveRequest {
  @OriginalValue()
  @NonNegativeInt()
  @Max(MAX_BACKUP_RESERVE_MIB)
  reserveMiB!: number;
}

export interface BackupSpaceResponse extends UpdateBackupReserveRequest {
  availableBytes: number | null;
  status: 'ok' | 'low' | 'unavailable';
}

export interface BackupResponse extends Required<CreateBackupRequest> {
  id: string;
  direction: BackupDirection;
  pending: boolean;
  unlinked: boolean;
  pendingDeletion: string | null;
  runCount: number;
  running: boolean;
  cleanupPending: boolean;
  overdue: boolean;
  recoveryWarning: 'missing' | 'stale' | null;
  lastCapturedAt: Date | null;
  lastCompleteAt: Date | null;
  lastCompletePublishedAt: Date | null;
  space?: BackupSpaceResponse;
  createdAt: Date;
  updatedAt: Date;
  lastRunAt?: Date | null;
  lastSuccessAt?: Date | null;
  nextRunAt?: Date | null;
  lastError?: ApiMessageKey | null;
  stats?: BackupStatsResponse | null;
}
