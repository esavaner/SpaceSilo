import type { TFunction } from 'i18next';

type UploadSummaryItem = {
  progress: number;
  status: string;
  warning?: string;
  placement?: string;
};

export const isUploadFinished = (status: string) =>
  ['uploaded', 'copied', 'moved', 'skipped', 'failed', 'canceled'].includes(status);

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

export const groupUploadBatches = <T extends { batchId: string }>(items: T[]) => {
  const batches = new Map<string, T[]>();
  for (const item of items) {
    const batch = batches.get(item.batchId);
    if (batch) batch.push(item);
    else batches.set(item.batchId, [item]);
  }
  return batches;
};

const hasAlbumWarning = (item: UploadSummaryItem) =>
  item.status === 'uploaded' && (Boolean(item.warning) || item.placement === 'not-in-target-album');

export function getUploadResult(t: TFunction, items: UploadSummaryItem[]) {
  const counts = { uploaded: 0, failed: 0, skipped: 0, canceled: 0, suspended: 0 };
  for (const { status } of items) {
    if (Object.hasOwn(counts, status)) counts[status as keyof typeof counts]++;
  }
  const albumWarning = items.some(hasAlbumWarning) ? t('uploads.albumWarning') : undefined;
  const outcomes = Object.entries(counts).filter(([, count]) => count > 0);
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
  const message = outcomes.map(([key, count]) => `${count} ${t(`uploads.result.${key}`)}`).join(' · ');
  return {
    title,
    tone: warning ? 'warning' : 'success',
    metrics: outcomes.map(([key, count]): [string, number] => [t(`uploads.status.${key}`), count]),
    albumWarning,
    message: canceled ? t('uploads.canceled') : albumWarning ? message + ' · ' + albumWarning : message,
  } as const;
}
