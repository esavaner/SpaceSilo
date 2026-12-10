import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { getUploadSummary } from '@/utils/upload-summary';
import { partitionDeviceMediaUploadItems } from '@/utils/device-media-upload-state';

export const UploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const deviceItems = partitionDeviceMediaUploadItems(device.items).manual;
  const { completed, progress, total } = getUploadSummary([...files.items, ...deviceItems]);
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
          <Text.Label>{t('uploads.details.phonePhotos')}</Text.Label>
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
