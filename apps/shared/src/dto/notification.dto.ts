import { IsBoolean, IsIn, Matches, ValidateIf } from 'class-validator';
import type { ApiMessageKey } from '../constants/api';
import type { GalleryScanMode } from '../constants/gallery';
import type { ShelfInviteResponse } from './shelf.dto';
import { BoundedString, NonNegativeInt } from './validation';

export class UploadNotificationRequest {
  @Matches(/^[a-zA-Z0-9-]{1,80}$/)
  batchId!: string;

  @IsIn(['files', 'gallery', 'phone'])
  source!: 'files' | 'gallery' | 'phone';

  @NonNegativeInt()
  uploaded!: number;

  @NonNegativeInt()
  duplicates!: number;

  @NonNegativeInt()
  skipped!: number;

  @NonNegativeInt()
  failed!: number;

  @NonNegativeInt()
  canceled!: number;

  @IsBoolean()
  albumWarning!: boolean;
}

export class SetNotificationReadRequest {
  // Omit the ID to mark all activity on this connection read.
  @ValidateIf((request: SetNotificationReadRequest) => !request.read || request.id !== undefined)
  @BoundedString(120)
  id?: string;

  @IsBoolean()
  read!: boolean;
}

export type BackupWarning =
  | { kind: 'backupWarning'; reason: 'overdue' | 'missing' | 'stale'; source: string; destination: string }
  | { kind: 'backupWarning'; reason: 'low' | 'unavailable' };

export type NotificationEvent =
  | BackupWarning
  | { kind: 'invite'; invite: ShelfInviteResponse }
  | ({ kind: 'upload' } & Omit<UploadNotificationRequest, 'batchId'>)
  | {
      kind: 'scan';
      mode: GalleryScanMode;
      processed: number;
      indexed: number;
      moved: number;
      skipped: number;
      unrecognized: number;
      failed: number;
      error: boolean;
    }
  | {
      kind: 'backup';
      shortfallBytes?: number;
      destination: string;
      durationMs: number;
      count?: number;
      error?: ApiMessageKey;
      cleanupPending?: boolean;
    };

export interface NotificationResponse {
  id: string;
  createdAt: Date;
  read: boolean;
  event: NotificationEvent;
}

export interface NotificationFeedResponse {
  revision: string;
  items: NotificationResponse[];
}
