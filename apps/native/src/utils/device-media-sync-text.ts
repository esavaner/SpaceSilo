import { translateDescriptor } from '../i18n/translate';
import { messageKey } from '../i18n/message-key';
import type { TFunction } from 'i18next';
import type { SyncProgress } from '../lib/device-media-sync-progress';
import type { DeviceMediaSyncRunStatus } from './device-media-sync-state';

export const syncIntervals: Record<number, string> = {
  360: 'sync.sixHours',
  720: 'sync.twelveHours',
  1440: 'sync.daily',
  10080: 'sync.weekly',
};

export function formatSyncProgress(t: TFunction, progress: SyncProgress & { status?: DeviceMediaSyncRunStatus }) {
  const { summary, activity, status = 'running' } = progress;
  const parts = [t('sync.progress.uploaded', { count: summary.uploaded })];
  for (const key of [
    'deduplicated',
    'excluded',
    'collisionsSkipped',
    'failed',
    'uncertain',
    'unavailable',
    'unsupported',
    'canceled',
    'missingPlacements',
    'incompleteScopes',
    'pending',
  ] as const) {
    if (summary[key]) parts.push(t(`sync.progress.${key}`, { count: summary[key] }));
  }
  parts.push(status === 'running' ? t(`sync.activity.${activity}`) : t(`sync.status.${status}`));
  return parts.join(' · ');
}

export const syncErrorText = (t: TFunction, error: string) => {
  const key = messageKey(error);
  if (/^(phone|sync)\.[a-zA-Z.]+$/.test(key)) return t(key, { defaultValue: t('sync.failed') });
  return translateDescriptor(t, error, 'sync.failed');
};
