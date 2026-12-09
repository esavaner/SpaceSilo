import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { DeviceMediaUploadQueue } from '@/components/DeviceMediaUploadQueue';
import { FileUploadQueue } from '@/components/FileUploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const total = files.items.length + device.items.length;
  const completed =
    files.items.filter((item) => item.status === 'uploaded' || item.status === 'skipped').length +
    device.completedCount;
  const progress = total
    ? Math.round(
        (files.items.reduce((sum, item) => sum + item.progress, 0) +
          device.items.reduce((sum, item) => sum + item.progress, 0)) /
          total
      )
    : 0;
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('uploads.details.title')}>
      <ModalTitle>{t('uploads.details.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t('uploads.summary.progress', { completed, total, progress })}
      </Text.S>
      {files.items.length > 0 ? (
        <>
          <Text.Label>{t('uploads.details.filesAndPhotos')}</Text.Label>
          <FileUploadQueue
            items={files.items}
            uploading={files.hasActiveUploads}
            onCancel={files.cancelItem}
            onRetry={files.retryItem}
          />
        </>
      ) : null}
      {device.items.length > 0 ? (
        <>
          <Text.Label>{t('uploads.details.phonePhotos')}</Text.Label>
          <DeviceMediaUploadQueue
            items={device.items}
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
            {t('uploads.details.cancelRemaining')}
          </Button>
        ) : null}
        <Button variant={hasActiveUploads ? 'secondary' : 'primary'} onPress={closeModal}>
          {t('common.actions.close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
