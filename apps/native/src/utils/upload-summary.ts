import { groupBy, type UploadNotificationRequest } from '@repo/shared/common';
import type { TFunction } from 'i18next';

export type UploadSummaryItem = {
  progress: number;
  status: string;
  result?: string;
  warning?: string;
  placement?: string;
};

export const isUploadFinished = (status: string) =>
  ['uploaded', 'copied', 'moved', 'skipped', 'failed', 'canceled'].includes(status);

// Large transfers can report the same rounded percentage many times.
export function onProgressChange(report: (percent: number) => void) {
  let previous: number | undefined;
  return (percent: number) => {
    if (previous === percent) return;
    previous = percent;
    report(percent);
  };
}

export const prioritizeUploadQueue = <T extends { status: string }>(items: T[]) => {
  const priority = (status: string) => {
    if (status === 'failed') return 1;
    if (status === 'suspended') return 2;
    if (status === 'queued') return 3;
    return isUploadFinished(status) ? 4 : 0;
  };
  const buckets: T[][] = [[], [], [], [], []];
  for (const item of items) buckets[priority(item.status)].push(item);
  return buckets.flat();
};

export const getUploadSummary = (items: UploadSummaryItem[]) => {
  const total = items.length;
  let completed = 0;
  let sum = 0;
  let inProgress = false;
  for (const item of items) {
    if (isUploadFinished(item.status)) {
      completed++;
      sum += 100;
    } else {
      if (item.status !== 'suspended') inProgress = true;
      sum += Math.max(0, Math.min(100, item.progress));
    }
  }
  const progress = total ? Math.round(sum / total) : 0;
  return { completed, progress, total, inProgress };
};

export const groupUploadBatches = <T extends { batchId: string }>(items: T[]) => groupBy(items, (item) => item.batchId);

const hasAlbumWarning = (item: UploadSummaryItem) =>
  item.status === 'uploaded' && (Boolean(item.warning) || item.placement === 'not-in-target-album');

export const uploadSourceLabel = (t: TFunction, source: UploadNotificationRequest['source']) =>
  t(source === 'phone' ? 'uploads.phone' : `nav.${source}`);

export const uploadStatusKey = ({ status, result }: UploadSummaryItem) =>
  status === 'uploaded' && result === 'deduplicated' ? 'duplicates' : status;

export function getUploadResult(t: TFunction, items: UploadSummaryItem[]) {
  const counts = { uploaded: 0, duplicates: 0, failed: 0, skipped: 0, canceled: 0, suspended: 0 };
  for (const item of items) {
    const key = uploadStatusKey(item);
    if (Object.hasOwn(counts, key)) counts[key as keyof typeof counts]++;
  }
  const { suspended, ...finished } = counts;
  const outcome = { ...finished, albumWarning: items.some(hasAlbumWarning) };
  return { ...getUploadOutcome(t, outcome, suspended), outcome };
}

export function getUploadOutcome(
  t: TFunction,
  outcome: Omit<UploadNotificationRequest, 'batchId' | 'source'>,
  suspended = 0
) {
  const { uploaded, duplicates, failed, skipped, canceled, albumWarning } = outcome;
  const counts = { uploaded, duplicates, failed, skipped, canceled, suspended };
  const albumMessage = albumWarning ? t('uploads.albumWarning') : undefined;
  const outcomes = Object.entries(counts).filter(([, count]) => count > 0);
  const warning = Boolean(failed || skipped || canceled || suspended || albumWarning);
  const stopped = canceled > 0 && outcomes.length === 1;
  const allFailed = failed > 0 && outcomes.length === 1;
  const title = allFailed
    ? t('uploads.batchFailed')
    : t(stopped ? 'uploads.stopped' : suspended ? 'uploads.paused' : warning ? 'uploads.issues' : 'uploads.completed');
  const message = outcomes.map(([key, count]) => `${count} ${t(`uploads.result.${key}`)}`).join(' · ');
  const details = albumMessage && !stopped ? message + ' · ' + albumMessage : message;
  return {
    title,
    tone: allFailed ? 'error' : warning ? 'warning' : 'success',
    metrics: outcomes.map(([key, count]): [string, number] => [t(`uploads.status.${key}`), count]),
    albumWarning: albumMessage,
    details,
    message: stopped ? t('uploads.canceled') : details,
  } as const;
}
