import { SummaryCard } from '../SummaryCard';
import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { getUploadResult, getUploadSummary } from '@/utils/upload-summary';
import { partitionDeviceMediaUploadItems } from '@/utils/device-media-upload-state';

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const deviceItems = partitionDeviceMediaUploadItems(device.items).manual;
  const items = [...files.items, ...deviceItems];
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;
  const summary = getUploadSummary(items);
  const result = !summary.inProgress && items.length ? getUploadResult(t, items) : null;

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('uploads.title')}>
      <ModalTitle>{t('uploads.title')}</ModalTitle>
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
            kind="file"
            items={files.items}
            uploading={files.hasActiveUploads}
            onCancel={files.cancelItem}
            onRetry={files.retryItem}
          />
        </>
      ) : null}
      {deviceItems.length > 0 ? (
        <>
          <Text.Label>{t('uploads.phone')}</Text.Label>
          <UploadQueue
            kind="device"
            items={deviceItems}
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
