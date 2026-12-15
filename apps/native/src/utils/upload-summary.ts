import type { TFunction } from 'i18next';

type UploadSummaryItem = {
  progress: number;
  status: string;
  warning?: string;
  placement?: string;
};

export const getUploadSummary = (items: UploadSummaryItem[]) => {
  const total = items.length;
  let completed = 0;
  let sum = 0;
  let inProgress = false;
  for (const item of items) {
    if (['uploaded', 'skipped', 'failed', 'canceled'].includes(item.status)) {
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

export const groupUploadBatches = <T extends { batchId: string }>(items: T[]) => {
  const batches = new Map<string, T[]>();
  for (const item of items) {
    const batch = batches.get(item.batchId);
    if (batch) batch.push(item);
    else batches.set(item.batchId, [item]);
  }
  return batches;
};

export const countUploadResults = (batch: UploadSummaryItem[]) => ({
  uploaded: batch.filter((item) => item.status === 'uploaded').length,
  skipped: batch.filter((item) => item.status === 'skipped').length,
  failed: batch.filter((item) => item.status === 'failed').length,
  suspended: batch.filter((item) => item.status === 'suspended').length,
  canceled: batch.filter((item) => item.status === 'canceled').length,
});

const hasAlbumWarning = (item: UploadSummaryItem) =>
  item.status === 'uploaded' && (Boolean(item.warning) || item.placement === 'not-in-target-album');

export function getUploadResult(t: TFunction, items: UploadSummaryItem[]) {
  const counts = countUploadResults(items);
  const albumWarning = items.some(hasAlbumWarning) ? t('uploads.albumWarning') : undefined;
  const outcomes = (['uploaded', 'failed', 'skipped', 'canceled', 'suspended'] as const).filter(
    (key) => counts[key] > 0
  );
  const warning = Boolean(counts.failed || counts.skipped || counts.canceled || counts.suspended || albumWarning);
  const canceled = items.length > 0 && counts.canceled === items.length;
  const title = t(
    canceled
      ? 'uploads.stopped'
      : counts.suspended
        ? 'uploads.paused'
        : warning
          ? 'uploads.issues'
          : 'uploads.completed'
  );
  const message = outcomes.map((key) => `${counts[key]} ${t(`uploads.result.${key}`)}`).join(' · ');
  return {
    title,
    tone: warning ? 'warning' : 'success',
    metrics: outcomes.map((key): [string, number] => [t(`uploads.status.${key}`), counts[key]]),
    albumWarning,
    message: canceled ? t('uploads.canceled') : albumWarning ? message + ' · ' + albumWarning : message,
  } as const;
}
