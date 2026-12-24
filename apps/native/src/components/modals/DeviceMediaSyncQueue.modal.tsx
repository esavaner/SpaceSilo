import { SecondaryText } from '../layout';
import { SyncSummary } from '../SyncSummary';
import { Button, EmptyState, Modal, ModalButtons, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { isUploadFinished } from '@/utils/upload-summary';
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
  const items = uploads.items.filter(
    (item) =>
      bound &&
      (item.status !== 'suspended' || profile.activeRunId === runtime.runId) &&
      item.serverId === profile.serverId &&
      item.accountId === profile.accountId &&
      item.automatic &&
      item.automatic.runId === runtime.runId
  );
  const active = items.some((item) => !isUploadFinished(item.status) && item.status !== 'suspended');

  return (
    <Modal closeLabel={t('close')} title={t('sync.queue.title')} size="wide">
      {['complete', 'failed', 'canceled'].includes(runtime.status) ? (
        <SyncSummary inModal />
      ) : runtime.runId || runtime.status === 'waiting' ? (
        <SecondaryText>{formatSyncProgress(t, runtime)}</SecondaryText>
      ) : null}
      {items.length > 0 ? (
        <UploadQueue
          items={items}
          uploading={active || runtime.status === 'running'}
          onCancel={uploads.cancelItem}
          onRetry={sync.retryUpload}
        />
      ) : (
        <EmptyState description={t('sync.queue.empty')} />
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
