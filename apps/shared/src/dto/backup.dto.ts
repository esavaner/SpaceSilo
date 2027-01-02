import { MAX_BACKUP_RESERVE_MIB, MAX_BACKUP_RETENTION, type BackupCategory } from '../constants/backup';
import type { ApiMessageKey } from '../constants/api';
import { IsBoolean, IsIn, IsString, IsUrl, IsUUID, Max, Matches, ValidateIf, IsOptional } from 'class-validator';
import {
  NonEmptyString,
  IfProvided,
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

export class CreateIncomingBackupRequest extends CreateBackupRequest {
  @IsOptional()
  @OriginalValue()
  @NonNegativeInt()
  @Max(MAX_BACKUP_RESERVE_MIB)
  allowanceMiB?: number | null;
}

export class BackupAllowanceRequest {
  @ValidateIf((_, value) => value !== null)
  @OriginalValue()
  @NonNegativeInt()
  @Max(MAX_BACKUP_RESERVE_MIB)
  allowanceMiB!: number | null;
}

export class BackupSpacePreviewRequest {
  @NonEmptyString()
  sourceServerKey!: string;
}

export class BrowseBackupRequest {
  @OptionalString()
  snapshot?: string;

  @OptionalString()
  path?: string;

  @OptionalCount()
  offset?: number;
}

export class DriveRequest {
  @Matches(/^[0-9a-f]{64}$/)
  revision!: string;
}

export interface DriveStatus {
  state: 'offline' | 'new' | 'ready' | 'running';
  revision?: string;
  driveId?: string;
  availableBytes?: number;
  lastSaved: string | null;
  error: ApiMessageKey | null;
}

export interface DrivePreview {
  revision: string;
  availableBytes: number;
  libraryBytes: number;
  reusedBytes: number;
  skippedGalleryFiles: number;
  newBytes: number;
  previous: string | null;
}

export interface DriveCleanup {
  revision: string;
  dates: string[];
  unfinished: boolean;
}

export class RecoverySelection {
  @NonEmptyString()
  backupId!: string;

  @NonEmptyString()
  snapshot!: string;

  @Matches(/^[0-9a-f]{64}$/)
  revision!: string;
}

export class PrepareRecoveryRequest extends RecoverySelection {
  @IsUrl({ require_tld: false })
  serverUrl!: string;
}

export class RecoveryDetailsRequest extends RecoverySelection {
  @NonNegativeInt()
  offset!: number;
}

export type RecoveryDetails = { users: string[]; shelves: string[]; nextOffset?: number };

export class ApproveRecoveryRequest extends RecoverySelection {
  @IsUUID()
  id!: string;

  @NonEmptyString()
  replacement!: string;

  @NonEmptyString()
  publicKey!: string;
}

export class StartRecoveryRequest {
  @NonEmptyString()
  publicKey!: string;
}

export interface RecoveryPoint extends RecoverySelection {
  source: string;
  capturedAt: string;
  publishedAt: string;
  users: number;
  shelves: number;
  albums: number;
  albumMembers: number;
  stats: BackupStatsResponse;
  manifest: { size: number; sha256: string };
  recovery: { size: number; sha256: string };
}

export type RecoveryDate =
  | RecoveryPoint
  | {
      snapshot: string | null;
      reason: 'partial' | 'legacy' | 'damaged' | 'unavailable';
    };

export type RecoveryPhase =
  | 'approval'
  | 'transferring'
  | 'verifying'
  | 'staged'
  | 'importing'
  | 'indexing'
  | 'albums'
  | 'releasing'
  | 'complete'
  | 'canceling';

export interface RecoveryGallery {
  processed: number;
  items: number;
  duplicates: number;
  unsupported: number;
  orphaned: number;
  albums: number;
  albumMembers: number;
}

export interface RecoveryReview {
  originalOwner: string;
  setupOwner: string;
  admins: string[];
  conflicts: string[];
  removedAuthors: number;
  disabled: number;
  grants: number;
}

export interface RecoveryStatus {
  replacement: string;
  volumes: { categories: BackupCategory[]; availableBytes: number | null }[];
  job:
    | (ApproveRecoveryRequest & {
        serverUrl: string;
        phase: RecoveryPhase;
        review: RecoveryReview | null;
        failedPath: string | null;
        imported: number;
        gallery: RecoveryGallery | null;
        derivatives: { ready: number; pending: number; failed: number } | null;
        error: ApiMessageKey | null;
        point: RecoveryPoint | null;
        bytes: number;
        verified: number;
      })
    | null;
}

export type BackupSnapshot = { pinned?: boolean; holdUntil?: string } & (
  | { id: string; createdAt: string; damage?: undefined; coverage?: 'complete' | 'partial'; publishedAt?: string }
  | { id: string; createdAt: string | null; damage: 'metadata'; stats: BackupStatsResponse }
  | { id: string; createdAt: string | null; damage: 'manifest' }
  | { id: string | null; createdAt: null; damage: 'identifier' }
);

export class UpdateBackupPinRequest {
  @OriginalValue()
  @IsBoolean()
  pinned!: boolean;
}

export class UpdateBackupFreezeRequest {
  @OriginalValue()
  @IsBoolean()
  frozen!: boolean;
}

export class BackupHoldRequest {
  @OriginalValue()
  @NonNegativeInt()
  @Max(MAX_BACKUP_RETENTION)
  holdDays!: number;

  @IfProvided()
  @Matches(/^[0-9a-f]{64}$/)
  revision?: string;
}

export interface BackupHoldPreview {
  revision: string;
  currentDays: number;
  affected: { publishedAt: string; holdUntil?: string }[];
}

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

  @IfProvided()
  @OriginalValue()
  @IsBoolean()
  confirmLastComplete?: boolean;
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

export interface BackupAllowance extends BackupSpaceResponse {
  allowanceMiB: number | null;
  committedBytes: number;
  temporaryBytes: number;
  reservedBytes: number;
  otherCommitmentsBytes: number;
  usableBytes: number | null;
  remainingBytes: number | null;
  uncertain: boolean;
}

export interface BackupResponse extends Required<CreateBackupRequest> {
  id: string;
  direction: BackupDirection;
  pending: boolean;
  unlinked: boolean;
  pendingDeletion: string | null;
  runCount: number;
  running: boolean;
  retryCount: number;
  progressAt: Date | null;
  processedBytes: number;
  totalBytes: number | null;
  waiting: boolean;
  missedSince: Date | null;
  cleanupPending: boolean;
  holdDays: number;
  frozen: boolean;
  overdue: boolean;
  recoveryWarning: 'missing' | 'stale' | null;
  lastCapturedAt: Date | null;
  lastCompleteAt: Date | null;
  lastCompletePublishedAt: Date | null;
  space?: BackupAllowance;
  shortfallBytes?: number | null;
  createdAt: Date;
  updatedAt: Date;
  lastRunAt?: Date | null;
  lastSuccessAt?: Date | null;
  nextRunAt?: Date | null;
  lastError?: ApiMessageKey | null;
  stats?: BackupStatsResponse | null;
}
