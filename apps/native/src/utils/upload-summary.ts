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
