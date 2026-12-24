import type { BackupSettings, UpdateBackupRequest } from '../dto/backup.dto';

export const MAX_BACKUP_RETENTION = 365;
export const backupPeriods = ['daily', 'weekly', 'monthly'] as const;
export const backupMedia = ['copyPhotos', 'copyFiles', 'copyNotes'] as const;

export const hasBackupMedia = (settings: BackupSettings) => backupMedia.some((key) => settings[key]);

// Only these settings travel between peers. Pairing keys and server identities stay separate.
export function backupSettings(input: UpdateBackupRequest, previous?: BackupSettings): BackupSettings {
  return {
    active: input.active ?? previous?.active ?? true,
    copyFiles: input.copyFiles ?? previous?.copyFiles ?? false,
    copyPhotos: input.copyPhotos ?? previous?.copyPhotos ?? false,
    copyNotes: input.copyNotes ?? previous?.copyNotes ?? false,
    schedule: input.schedule ?? previous?.schedule ?? '',
    daily: input.daily ?? previous?.daily ?? 7,
    weekly: input.weekly ?? previous?.weekly ?? 4,
    monthly: input.monthly ?? previous?.monthly ?? 12,
  };
}
