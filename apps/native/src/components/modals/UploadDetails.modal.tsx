import { SummaryCard } from '../SummaryCard';
import { Button, ProgressBar, Text } from '@repo/shared/native';
import { CompactStack, FormActions, InsetPanel, SecondaryText, WrappingRow } from '../layout';
import { useTranslation } from 'react-i18next';
import { QueueCancelButton, UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { useTransfers } from '@/providers/TransferProvider';
import { getUploadResult, getUploadSummary } from '@/utils/upload-summary';
import { useQueuedCollision } from './UploadCollision.modal';

export function useManualUploads() {
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const queues = [
    { source: 'files', items: files.items, queue: files },
    { source: 'phone', items: device.manualItems, queue: device },
  ] as const;
  return {
    queues,
    items: [...files.items, ...device.manualItems],
    hasActiveUploads: queues.some(({ queue }) => queue.hasActiveUploads),
  };
}

function QueueProgress({ title, summary }: { title: string; summary: ReturnType<typeof getUploadSummary> }) {
  const { t } = useTranslation();
  if (!summary.inProgress || summary.total === 1) return <Text.Label>{title}</Text.Label>;
  return (
    <InsetPanel>
      <WrappingRow style={{ justifyContent: 'space-between' }}>
        <Text.Label>{title}</Text.Label>
        <SecondaryText>{t('uploads.progress', summary)}</SecondaryText>
      </WrappingRow>
      <ProgressBar label={title} value={summary.progress} />
    </InsetPanel>
  );
}

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { queues, items, hasActiveUploads } = useManualUploads();
  const transfers = useTransfers();
  const prompt = useQueuedCollision();
  if (prompt) return prompt;
  const { jobs } = transfers;
  const transferSummary = getUploadSummary(jobs);
  const transferring = transferSummary.inProgress;
  const warnBeforeClearing = !transferring && jobs.some((job) => job.status === 'failed' || job.status === 'canceled');
  const transferInFooter = !items.length && !warnBeforeClearing;
  const transferAction =
    jobs.length > 0 &&
    (transferring ? (
      <QueueCancelButton onPress={() => transfers.cancel()}>{t('transfers.cancelRemaining')}</QueueCancelButton>
    ) : (
      <Button variant="secondary" onPress={transfers.dismiss}>
        {t('transfers.dismiss')}
      </Button>
    ));
  const groups = queues.filter(({ items }) => items.length);
  const summary = getUploadSummary(items);
  const result = !summary.inProgress && items.length ? getUploadResult(t, items) : null;

  const header =
    items.length || jobs.length ? (
      <CompactStack>
        {jobs.length > 0 && (transferring || !items.length) && (
          <QueueProgress title={t('transfers.title')} summary={transferSummary} />
        )}
        {result ? (
          <SummaryCard inModal title={result.title} tone={result.tone} metrics={result.metrics}>
            {result.albumWarning && <Text.S>{result.albumWarning}</Text.S>}
          </SummaryCard>
        ) : groups.length ? (
          <QueueProgress
            title={t(groups.length > 1 ? 'uploads.title' : `uploads.${groups[0].source}`)}
            summary={summary}
          />
        ) : null}
      </CompactStack>
    ) : null;
  return (
    <UploadQueue
      title={t('uploads.queue')}
      empty={t('uploads.empty')}
      header={header}
      groups={[
        {
          source: 'transfers',
          label: t('transfers.title'),
          items: jobs,
          uploading: transferring,
          onCancel: transfers.cancel,
          onRetry: transfers.retry,
          after: !transferInFooter && (
            <>
              {warnBeforeClearing && <SecondaryText>{t('transfers.clearHelp')}</SecondaryText>}
              <FormActions>{transferAction}</FormActions>
            </>
          ),
        },
        ...groups.map(({ source, items, queue }) => ({
          source,
          label: t(`uploads.${source}`),
          items,
          uploading: queue.hasActiveUploads,
          onCancel: queue.cancelItem,
          onRetry: queue.retryItem,
        })),
      ]}
      actions={
        <>
          {transferInFooter && transferAction}
          {hasActiveUploads && (
            <QueueCancelButton onPress={() => queues.forEach(({ queue }) => queue.cancelRemaining())}>
              {t('uploads.cancelAll')}
            </QueueCancelButton>
          )}
        </>
      }
    />
  );
};
