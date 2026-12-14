import type { TFunction } from 'i18next';
import type { SyncProgress } from '../lib/device-media-sync-progress';
import type { DeviceMediaSyncRunStatus } from './device-media-sync-state';

export function formatSyncProgress(t: TFunction, progress: SyncProgress & { status?: DeviceMediaSyncRunStatus }) {
  const { summary, activity, status = 'running' } = progress;
  const parts = [t('deviceMedia.sync.progress.uploaded', { count: summary.uploaded })];
  for (const key of [
    'deduplicated',
    'excluded',
    'collisionsSkipped',
    'failed',
    'uncertain',
    'canceled',
    'missingPlacements',
    'incompleteScopes',
    'pending',
  ] as const) {
    if (summary[key]) parts.push(t(`deviceMedia.sync.progress.${key}`, { count: summary[key] }));
  }
  parts.push(
    status === 'running' ? t(`deviceMedia.sync.activity.${activity}`) : t(`deviceMedia.sync.states.${status}`)
  );
  return parts.join(' · ');
}

export const syncErrorText = (t: TFunction, error: string) =>
  /^(errors|api|deviceMedia)\./.test(error) ? t(error, { defaultValue: t('errors.deviceMediaSyncFailed') }) : error;
