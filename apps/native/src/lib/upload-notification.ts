import type { UploadNotificationRequest } from '@repo/shared/common';
import { recordToast, toast } from './toast';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';
import { getUploadResult, isUploadFinished, type UploadSummaryItem } from '../utils/upload-summary';

export function notifyUpload(
  t: TFunction,
  queryClient: QueryClient,
  server: ServerConnectionWithClient | undefined,
  source: UploadNotificationRequest['source'],
  batch: (UploadSummaryItem & { accountId: string; batchId: string })[]
) {
  const { accountId, batchId } = batch[0];
  if (!server || server.client.account?.id !== accountId) return;
  const { message, tone, outcome } = getUploadResult(t, batch);
  const label = t(source === 'phone' ? 'uploads.phone' : `nav.${source}`);
  const description = `${server.label} · ${label}`;
  if (batch.some((item) => !isUploadFinished(item.status))) {
    toast[tone]('uploadPaused', message, { description });
    return;
  }
  toast[tone]('serverUpload', message, { description });

  // Recording the summary is best effort. A connection failure must not fail the transfer.
  void server.client.notifications.upload({ batchId, source, ...outcome }).then(
    () => queryClient.invalidateQueries({ queryKey: ['notifications', server.id] }),
    () => {
      if (server.client.account?.id === accountId) {
        recordToast('uploadFallback', { tone, title: message, description, accounts: [`${server.id}:${accountId}`] });
      }
    }
  );
}
