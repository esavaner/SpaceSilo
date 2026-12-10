import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import {
  isDeviceMediaUploadTerminal,
  partitionDeviceMediaUploadItems,
  prioritizeDeviceMediaUploadQueue,
} from '@/utils/device-media-upload-state';
import { getUploadSummary } from '@/utils/upload-summary';

export const DeviceMediaSyncQueueModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const sync = useDeviceMediaSync();
  const uploads = useDeviceMediaUpload();
  const items = prioritizeDeviceMediaUploadQueue(partitionDeviceMediaUploadItems(uploads.items).automatic);
  const active = items.some((item) => !isDeviceMediaUploadTerminal(item.status) && item.status !== 'failed');
  const { completed, progress, total } = getUploadSummary(items);

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('deviceMedia.sync.queue.title')}>
      <ModalTitle>{t('deviceMedia.sync.queue.title')}</ModalTitle>
      {items.length > 0 ? (
        <>
          <Text.S color={theme.colors.text.secondary}>
            {t('deviceMedia.sync.queue.progress', { completed, total, progress })}
          </Text.S>
          <UploadQueue
            kind="device"
            items={items}
            uploading={active}
            pageSize={20}
            onCancel={uploads.cancelItem}
            onRetry={uploads.retryItem}
          />
        </>
      ) : (
        <Text.S color={theme.colors.text.secondary}>{t('deviceMedia.sync.queue.empty')}</Text.S>
      )}
      <ModalButtons>
        {active ? (
          <Button variant="destructive" onPress={sync.cancelRun}>
            {t('deviceMedia.sync.queue.cancelRun')}
          </Button>
        ) : null}
        <Button variant={active ? 'secondary' : 'primary'} onPress={closeModal}>
          {t('common.actions.close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
