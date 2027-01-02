import type { BackupSettings, RecoveryPoint, UpdateBackupRequest } from '../dto/backup.dto';

export const MAX_BACKUP_RETENTION = 365;
export const MAX_BACKUP_RESERVE_MIB = 2_147_483_647;
export const BACKUP_GRACE_HOURS = 1;
export const backupPeriods = ['daily', 'weekly', 'monthly'] as const;
export const backupOption = { photos: 'copyPhotos', files: 'copyFiles', notes: 'copyNotes' } as const;
export type BackupCategory = keyof typeof backupOption;

export function removesLastComplete(
  snapshots: readonly { id: string | null; damage?: string; coverage?: string }[],
  snapshot?: string
) {
  const complete = snapshots.filter((item) => !item.damage && item.coverage === 'complete');
  return snapshot === undefined ? complete.length > 0 : complete.length === 1 && complete[0]?.id === snapshot;
}

export function recoveryPublished(phase: string) {
  return phase === 'releasing' || phase === 'complete';
}

export const recoveryBytes = (point: RecoveryPoint, categories: readonly BackupCategory[]) =>
  categories.reduce(
    (bytes, category) =>
      bytes + point.stats[category].sizeBytes + (category === 'notes' ? point.manifest.size + point.recovery.size : 0),
    0
  );
export const backupCategories = Object.keys(backupOption) as readonly BackupCategory[];
export type BackupScope = Pick<BackupSettings, 'copyPhotos' | 'copyFiles' | 'copyNotes' | 'entireLibrary'>;
export const selectedBackupCategories = (settings: BackupScope) =>
  backupCategories.filter((category) => settings[backupOption[category]]);

// Only these settings travel between peers. Pairing keys and server identities stay separate.
export function backupSettings(input: UpdateBackupRequest, previous?: BackupSettings): BackupSettings {
  const copyFiles = input.copyFiles ?? previous?.copyFiles ?? false;
  const copyPhotos = input.copyPhotos ?? previous?.copyPhotos ?? false;
  const copyNotes = input.copyNotes ?? previous?.copyNotes ?? false;
  return {
    active: input.active ?? previous?.active ?? true,
    copyFiles,
    copyPhotos,
    copyNotes,
    entireLibrary: copyFiles && copyPhotos && copyNotes && (input.entireLibrary ?? previous?.entireLibrary ?? false),
    schedule: input.schedule ?? previous?.schedule ?? '',
    daily: input.daily ?? previous?.daily ?? 7,
    weekly: input.weekly ?? previous?.weekly ?? 4,
    monthly: input.monthly ?? previous?.monthly ?? 12,
  };
}
