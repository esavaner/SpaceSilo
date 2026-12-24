import { SummaryCard } from '../SummaryCard';
import { Button, EmptyState, Modal, ModalButtons, Text, useModal } from '@repo/shared/native';
import { CompactStack, SecondaryText } from '../layout';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { useTransfers } from '@/providers/TransferProvider';
import { getUploadResult, getUploadSummary } from '@/utils/upload-summary';
import { useQueuedCollision } from './UploadCollision.modal';

export function useManualUploads() {
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const queues = [
    { label: 'uploads.files', items: files.items, queue: files },
    { label: 'uploads.phone', items: device.manualItems, queue: device },
  ];
  return {
    queues,
    items: [...files.items, ...device.manualItems],
    hasActiveUploads: queues.some(({ queue }) => queue.hasActiveUploads),
  };
}

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { queues, items, hasActiveUploads } = useManualUploads();
  const transfers = useTransfers();
  const prompt = useQueuedCollision();
  if (prompt) return prompt;
  const { jobs } = transfers;
  const transferring = getUploadSummary(jobs).inProgress;
  const summary = getUploadSummary(items);
  const result = !summary.inProgress && items.length ? getUploadResult(t, items) : null;

  return (
    <Modal size="wide" closeLabel={t('close')} title={t('uploads.queue')}>
      {!jobs.length && !items.length ? <EmptyState description={t('uploads.empty')} /> : null}
      {jobs.length > 0 ? (
        <CompactStack>
          <Text.Label>{t('transfers.title')}</Text.Label>
          <UploadQueue items={jobs} uploading={transferring} onCancel={transfers.cancel} onRetry={transfers.retry} />
          {transferring ? (
            <Button variant="destructive" onPress={() => transfers.cancel()}>
              {t('transfers.cancelRemaining')}
            </Button>
          ) : (
            <>
              {jobs.some((job) => job.status === 'failed' || job.status === 'canceled') && (
                <SecondaryText>{t('transfers.clearHelp')}</SecondaryText>
              )}
              <Button variant="secondary" onPress={transfers.dismiss}>
                {t('transfers.dismiss')}
              </Button>
            </>
          )}
        </CompactStack>
      ) : null}
      {result ? (
        <SummaryCard inModal title={result.title} tone={result.tone} metrics={result.metrics}>
          {result.albumWarning && <Text.S>{result.albumWarning}</Text.S>}
        </SummaryCard>
      ) : hasActiveUploads ? (
        <SecondaryText>{t('uploads.progress', summary)}</SecondaryText>
      ) : null}
      {queues.map(
        ({ label, items, queue }) =>
          items.length > 0 && (
            <CompactStack key={label}>
              <Text.Label>{t(label)}</Text.Label>
              <UploadQueue
                items={items}
                uploading={queue.hasActiveUploads}
                onCancel={queue.cancelItem}
                onRetry={queue.retryItem}
              />
            </CompactStack>
          )
      )}
      <ModalButtons>
        {hasActiveUploads ? (
          <Button variant="destructive" onPress={() => queues.forEach(({ queue }) => queue.cancelRemaining())}>
            {t('uploads.cancelAll')}
          </Button>
        ) : null}
        <Button variant={hasActiveUploads ? 'secondary' : 'primary'} onPress={closeModal}>
          {t('close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
