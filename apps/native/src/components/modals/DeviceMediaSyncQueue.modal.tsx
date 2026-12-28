import { InsetPanel, SecondaryText } from '../layout';
import { SyncSummary } from '../SyncSummary';
import { useTranslation } from 'react-i18next';
import { QueueCancelButton, UploadQueue } from '@/components/UploadQueue';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { isActiveDeviceMediaUpload } from '@/utils/device-media-upload-state';
import { findAccountServer } from '@/utils/common';
import { formatSyncProgress } from '@/utils/device-media-sync-text';
import { useServerContext } from '@/providers/ServerProvider';

export const DeviceMediaSyncQueueModal = () => {
  const { t } = useTranslation();
  const sync = useDeviceMediaSync();
  const uploads = useDeviceMediaUpload();
  const { servers } = useServerContext();
  const { profile, runtime } = sync;
  const bound = findAccountServer(servers, profile);
  const items = uploads.items.filter(
    (item) =>
      bound &&
      (item.status !== 'suspended' || profile.activeRunId === runtime.runId) &&
      item.serverId === profile.serverId &&
      item.accountId === profile.accountId &&
      item.automatic &&
      item.automatic.runId === runtime.runId
  );
  const active = items.some(isActiveDeviceMediaUpload);

  return (
    <UploadQueue
      title={t('sync.queue.title')}
      empty={t('sync.queue.empty')}
      header={
        ['complete', 'failed', 'canceled'].includes(runtime.status) ? (
          <SyncSummary inModal />
        ) : runtime.runId || runtime.status === 'waiting' ? (
          <InsetPanel>
            <SecondaryText>{formatSyncProgress(t, runtime)}</SecondaryText>
          </InsetPanel>
        ) : null
      }
      groups={[
        {
          source: 'phone',
          label: t('sync.queue.title'),
          items,
          uploading: active || runtime.status === 'running',
          onCancel: uploads.cancelItem,
          onRetry: sync.retryUpload,
        },
      ]}
      actions={
        profile.activeRunId ? (
          <QueueCancelButton onPress={sync.cancelRun}>{t('sync.queue.cancel')}</QueueCancelButton>
        ) : null
      }
    />
  );
};
