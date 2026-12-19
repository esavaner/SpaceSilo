import {
  isRecord,
  parseServerBaseUrl,
  readApiMessage,
  sanitizeServerKey,
  type Backup,
  type BackupResponse,
  type BackupStatsResponse,
  type CreateBackupRequest,
  type UpdateBackupRequest,
} from '@repo/shared/server';
import { CronExpressionParser } from 'cron-parser';
import { Err, requireText } from './api-message';

function serverUrl(value: string) {
  const url = parseServerBaseUrl(value);
  if (!url) throw Err.BadRequest('api.backupsInvalidServerUrl');
  if (url.protocol !== 'https:') throw Err.BadRequest('api.backup.https');
  return url.href.replace(/\/+$/, '');
}

export function nextRun(schedule: string) {
  try {
    return CronExpressionParser.parse(schedule).next().toDate();
  } catch {
    throw Err.BadRequest('api.backupsInvalidSchedule');
  }
}

export function backupOptions(dto: UpdateBackupRequest, previous?: Backup) {
  const schedule = requireText(dto.schedule ?? previous?.schedule, 'api.backupsInvalidSchedule');
  nextRun(schedule);
  const copyPhotos = dto.copyPhotos ?? previous?.copyPhotos ?? false;
  const copyFiles = dto.copyFiles ?? previous?.copyFiles ?? false;
  const copyNotes = dto.copyNotes ?? previous?.copyNotes ?? false;
  if (!copyPhotos && !copyFiles && !copyNotes) throw Err.BadRequest('api.backupsSelectMediaType');
  return {
    active: dto.active ?? previous?.active ?? true,
    schedule,
    copyPhotos,
    copyFiles,
    copyNotes,
    daily: dto.daily ?? previous?.daily ?? 7,
    weekly: dto.weekly ?? previous?.weekly ?? 4,
    monthly: dto.monthly ?? previous?.monthly ?? 12,
  };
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
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw Err.BadRequest('api.backup.syncFailed');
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
  const { sealedKey: _sealed, peerKey: _peer, createdById: _creator, lastError, lastStats, ...response } = backup;
  return {
    ...response,
    lastError: lastError ? (readApiMessage(lastError)?.message ?? 'api.backup.syncFailed') : null,
    stats: lastStats ? backupStats(lastStats) : null,
  };
}
