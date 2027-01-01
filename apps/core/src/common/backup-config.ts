import {
  BACKUP_GRACE_HOURS,
  isNonNegativeSafeInteger,
  backupSettings,
  selectedBackupCategories,
  isRecord,
  parseServerBaseUrl,
  readApiMessage,
  sanitizeServerKey,
} from '@repo/shared/common';
import type {
  Backup,
  BackupResponse,
  BackupStatsResponse,
  CreateBackupRequest,
  UpdateBackupRequest,
} from '@repo/shared/server';
import { CronExpressionParser } from 'cron-parser';
import { Err, requireText } from './api-message';

export function serverUrl(value: string) {
  const url = parseServerBaseUrl(value);
  if (!url) throw Err.BadRequest('api.backupsInvalidServerUrl');
  if (!url.startsWith('https://')) throw Err.BadRequest('api.backup.https');
  return url;
}

export function nextRun(schedule: string, currentDate?: Date, tz?: string) {
  try {
    return CronExpressionParser.parse(schedule, { currentDate, tz }).next().toDate();
  } catch {
    throw Err.BadRequest('api.backupsInvalidSchedule');
  }
}

type Schedule = Pick<
  Backup,
  | 'active'
  | 'pending'
  | 'unlinked'
  | 'schedule'
  | 'scheduleStartedAt'
  | 'scheduleTimeZone'
  | 'createdAt'
  | 'lastSuccessAt'
>;

export function backupOverdue(backup: Schedule, now = Date.now()) {
  if (!backup.active || backup.pending || backup.unlinked) return false;
  const start = backup.scheduleStartedAt ?? backup.createdAt;
  const since = backup.lastSuccessAt && backup.lastSuccessAt > start ? backup.lastSuccessAt : start;
  const due = nextRun(backup.schedule, since, backup.scheduleTimeZone ?? undefined);
  return now >= due.getTime() + BACKUP_GRACE_HOURS * 3_600_000;
}

export function recoveryWarning(backup: Schedule & Pick<Backup, 'lastCompleteAt' | 'recoveryStartedAt'>) {
  if (!backup.recoveryStartedAt || backup.pending || backup.unlinked) return null;
  if (!backup.lastCompleteAt) return 'missing';
  return backupOverdue({ ...backup, lastSuccessAt: backup.lastCompleteAt, scheduleStartedAt: backup.recoveryStartedAt })
    ? 'stale'
    : null;
}

export function backupOptions(dto: UpdateBackupRequest, previous?: Backup) {
  const settings = backupSettings(dto, previous);
  settings.schedule = requireText(settings.schedule, 'api.backupsInvalidSchedule');
  nextRun(settings.schedule);
  if (dto.entireLibrary && !settings.entireLibrary) throw Err.BadRequest('api.backup.entireLibrary');
  if (!selectedBackupCategories(settings).length) throw Err.BadRequest('api.backupsSelectMediaType');
  return settings;
}

export function backupConfig(dto: CreateBackupRequest) {
  const sourceServerBaseUrl = serverUrl(dto.sourceServerBaseUrl);
  const destinationServerBaseUrl = serverUrl(dto.destinationServerBaseUrl);
  const sourceServerKey = sanitizeServerKey(dto.sourceServerKey);
  const destinationServerKey = sanitizeServerKey(dto.destinationServerKey);
  if (!sourceServerKey || !destinationServerKey) throw Err.BadRequest('api.backupsServerKeyRequired');
  if (sourceServerBaseUrl === destinationServerBaseUrl || sourceServerKey === destinationServerKey)
    throw Err.BadRequest('api.backupsServersMustDiffer');
  return {
    ...backupOptions(dto),
    sourceServerBaseUrl,
    sourceServerKey,
    sourceServerLabel: requireText(dto.sourceServerLabel, 'api.backupsSourceLabelRequired'),
    destinationServerBaseUrl,
    destinationServerKey,
    destinationServerLabel: requireText(dto.destinationServerLabel, 'api.backupsDestinationLabelRequired'),
  };
}

export function backupStats(value: unknown): BackupStatsResponse {
  function count(n: unknown) {
    if (!isNonNegativeSafeInteger(n)) throw Err.BadRequest('api.backup.syncFailed');
    return n;
  }
  function stats(item: unknown) {
    if (!isRecord(item)) throw Err.BadRequest('api.backup.syncFailed');
    return { count: count(item.count), sizeBytes: count(item.sizeBytes) };
  }
  if (!isRecord(value)) throw Err.BadRequest('api.backup.syncFailed');
  return {
    photos: stats(value.photos),
    files: stats(value.files),
    notes: stats(value.notes),
    totalCount: count(value.totalCount),
    totalSizeBytes: count(value.totalSizeBytes),
  };
}

export function backupResponse(backup: Backup): BackupResponse {
  const {
    sealedKey: _sealed,
    peerKey: _peer,
    createdById: _creator,
    pendingPublication: _pending,
    lastPublication: _published,
    scheduleStartedAt: _started,
    scheduleTimeZone: _zone,
    recoveryStartedAt: _recovery,
    lastError,
    lastStats,
    ...response
  } = backup;
  return {
    ...response,
    overdue: backupOverdue(backup),
    recoveryWarning: recoveryWarning(backup),
    lastError: lastError ? (readApiMessage(lastError)?.message ?? 'api.backup.syncFailed') : null,
    stats: lastStats ? backupStats(lastStats) : null,
  };
}
