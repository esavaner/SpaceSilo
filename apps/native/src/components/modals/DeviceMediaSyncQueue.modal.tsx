import { SyncSummary } from '../SyncSummary';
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
import { formatSyncProgress } from '@/utils/device-media-sync-text';
import { useServerContext } from '@/providers/ServerProvider';

export const DeviceMediaSyncQueueModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const sync = useDeviceMediaSync();
  const uploads = useDeviceMediaUpload();
  const { servers } = useServerContext();
  const { profile, runtime } = sync;
  const bound = servers.some(
    (server) => server.id === profile.serverId && server.client.account?.id === profile.accountId
  );
  const items = prioritizeDeviceMediaUploadQueue(
    partitionDeviceMediaUploadItems(uploads.items).automatic.filter(
      (item) =>
        bound &&
        (item.status !== 'suspended' || profile.activeRunId === runtime.runId) &&
        item.serverId === profile.serverId &&
        item.accountId === profile.accountId &&
        item.automatic?.runId === runtime.runId
    )
  );
  const active = items.some(
    (item) => !isDeviceMediaUploadTerminal(item.status) && item.status !== 'failed' && item.status !== 'suspended'
  );

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('sync.queue.title')}>
      <ModalTitle>{t('sync.queue.title')}</ModalTitle>
      {['complete', 'failed', 'canceled'].includes(runtime.status) ? (
        <SyncSummary inModal />
      ) : runtime.runId || runtime.status === 'waiting' ? (
        <Text.S color={theme.colors.text.secondary}>{formatSyncProgress(t, runtime)}</Text.S>
      ) : null}
      {items.length > 0 ? (
        <UploadQueue
          kind="device"
          items={items}
          uploading={active || runtime.status === 'running'}
          pageSize={20}
          onCancel={uploads.cancelItem}
          onRetry={sync.retryUpload}
        />
      ) : (
        <Text.S color={theme.colors.text.secondary}>{t('sync.queue.empty')}</Text.S>
      )}
      <ModalButtons>
        {profile.activeRunId ? (
          <Button variant="destructive" onPress={sync.cancelRun}>
            {t('sync.queue.cancel')}
          </Button>
        ) : null}
        <Button variant={profile.activeRunId ? 'secondary' : 'primary'} onPress={closeModal}>
          {t('close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
