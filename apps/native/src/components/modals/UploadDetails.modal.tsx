import { SummaryCard } from '../SummaryCard';
import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { useTransfers } from '@/providers/TransferProvider';
import { getUploadResult, getUploadSummary, prioritizeUploadQueue } from '@/utils/upload-summary';
import { useQueuedCollision } from './UploadCollision.modal';

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const transfers = useTransfers();
  const prompt = useQueuedCollision();
  if (prompt) return prompt;
  const jobs = prioritizeUploadQueue(transfers.jobs);
  const transferring = getUploadSummary(jobs).inProgress;
  const items = [...files.items, ...device.manualItems];
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;
  const summary = getUploadSummary(items);
  const result = !summary.inProgress && items.length ? getUploadResult(t, items) : null;

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('uploads.queue')}>
      <ModalTitle>{t('uploads.queue')}</ModalTitle>
      {!jobs.length && !items.length ? <Text.S>{t('uploads.empty')}</Text.S> : null}
      {jobs.length > 0 ? (
        <>
          <Text.Label>{t('transfers.title')}</Text.Label>
          <UploadQueue
            items={jobs}
            pageSize={20}
            uploading={transferring}
            onCancel={transfers.cancel}
            onRetry={transfers.retry}
          />
          {transferring ? (
            <Button variant="destructive" onPress={() => transfers.cancel()}>
              {t('transfers.cancelRemaining')}
            </Button>
          ) : (
            <>
              {jobs.some((job) => job.status === 'failed' || job.status === 'canceled') && (
                <Text.S color={theme.colors.text.secondary}>{t('transfers.clearHelp')}</Text.S>
              )}
              <Button variant="secondary" onPress={transfers.dismiss}>
                {t('transfers.dismiss')}
              </Button>
            </>
          )}
        </>
      ) : null}
      {result ? (
        <SummaryCard inModal title={result.title} tone={result.tone} metrics={result.metrics}>
          {result.albumWarning && <Text.S>{result.albumWarning}</Text.S>}
        </SummaryCard>
      ) : hasActiveUploads ? (
        <Text.S color={theme.colors.text.secondary}>{t('uploads.progress', summary)}</Text.S>
      ) : null}
      {files.items.length > 0 ? (
        <>
          <Text.Label>{t('uploads.files')}</Text.Label>
          <UploadQueue
            items={files.items}
            uploading={files.hasActiveUploads}
            onCancel={files.cancelItem}
            onRetry={files.retryItem}
          />
        </>
      ) : null}
      {device.manualItems.length > 0 ? (
        <>
          <Text.Label>{t('uploads.phone')}</Text.Label>
          <UploadQueue
            items={device.manualItems}
            uploading={device.hasActiveUploads}
            onCancel={device.cancelItem}
            onRetry={device.retryItem}
          />
        </>
      ) : null}
      <ModalButtons>
        {hasActiveUploads ? (
          <Button
            variant="destructive"
            onPress={() => {
              files.cancelRemaining();
              device.cancelRemaining();
            }}
          >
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
