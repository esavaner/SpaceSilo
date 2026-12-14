type UploadSummaryItem = {
  progress: number;
  status: string;
};

export const getUploadSummary = (items: UploadSummaryItem[]) => {
  const total = items.length;
  const completed = items.filter((item) => item.status === 'uploaded' || item.status === 'skipped').length;
  const progress = total
    ? Math.round(items.reduce((sum, item) => sum + Math.max(0, Math.min(100, item.progress)), 0) / total)
    : 0;
  return { completed, progress, total };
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
  canceled: batch.filter((item) => item.status === 'canceled').length,
});
