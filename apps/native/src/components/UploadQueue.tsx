import { CompactStack, ItemDetails, Row } from './layout';
import { Button, Icon, ProgressBar, Text, theme, useThemeColors } from '@repo/shared/native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadItem } from '@/providers/DeviceMediaUploadProvider';
import type { FileUploadItem } from '@/providers/FileUploadProvider';
import type { TransferJob } from '@/providers/TransferProvider';
import { tApiErr } from '@/i18n/translate';
import { isUploadFinished } from '@/utils/upload-summary';
import { fileSize } from '@/utils/common';
import { syncErrorText } from '@/utils/device-media-sync-text';

type UploadQueueProps = {
  items: FileUploadItem[] | DeviceMediaUploadItem[] | TransferJob[];
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  pageSize?: number;
  uploading: boolean;
};

const QueueItemContainer = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  background-color: ${theme.colors.surface.weak};
`;

const ItemActions = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
  gap: ${theme.spacing[200]};
`;

const PageActions = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[200]};
`;

export const UploadQueue = (props: UploadQueueProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const [page, setPage] = useState(0);
  if (props.items.length === 0) return null;

  const pageSize = Math.max(1, props.pageSize ?? props.items.length);
  const pageCount = Math.ceil(props.items.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  const pageStart = currentPage * pageSize;
  const pageEnd = (currentPage + 1) * pageSize;
  const items = props.items.slice(pageStart, pageEnd);

  const statusColor = (status: string) => {
    if (['uploaded', 'moved', 'copied'].includes(status)) return colors.success.default;
    if (status === 'failed') return colors.error.default;
    return colors.text.secondary;
  };

  return (
    <>
      <CompactStack accessibilityLabel={t('uploads.queue')}>
        {items.map((item) => {
          const device = 'deviceItem' in item;
          const transfer = 'run' in item;
          const error = transfer
            ? item.status === 'failed' && tApiErr(t, item.error, 'transfers.interrupted')
            : device && item.error
              ? syncErrorText(t, item.error)
              : item.error;
          const note = transfer
            ? item.kind === 'gallery'
              ? [
                  `${item.source.label} → ${item.destination.label}`,
                  item.filePath,
                  item.status === 'skipped' && t('gallery.transfer.skipped'),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : `${item.source.label} /${item.uri} → ${item.destination.label} /${item.filePath ?? item.path}`
            : device
              ? item.placement === 'not-in-target-album'
                ? t('phone.upload.missingAlbum')
                : undefined
              : item.warning;
          const canCancel = !isUploadFinished(item.status);
          const canRetry = item.status === 'failed' || (!device && item.status === 'canceled');
          const cleanup = transfer && canRetry && item.action === 'move' && item.filePath;
          const progress = Math.max(0, Math.min(100, item.progress));
          const color = statusColor(item.status);
          return (
            <QueueItemContainer key={item.id}>
              <Row>
                {['uploaded', 'moved', 'copied'].includes(item.status) ? (
                  <Icon.CircleCheck size={18} color={color} aria-hidden />
                ) : item.status === 'failed' ? (
                  <Icon.TriangleExclamationPoint size={18} color={color} aria-hidden />
                ) : item.status === 'skipped' ? (
                  <Icon.Info size={18} color={color} aria-hidden />
                ) : device || (transfer && item.kind === 'gallery') ? (
                  <Icon.Image size={18} color={color} aria-hidden />
                ) : (
                  <Icon.FileText size={18} color={color} aria-hidden />
                )}
                <ItemDetails>
                  <Text.M numberOfLines={1}>{item.name}</Text.M>
                  <Text.Caption color={color}>
                    {typeof item.size === 'number' ? `${fileSize(item.size)} · ` : ''}
                    {t(`${transfer ? 'transfers' : 'uploads'}.status.${item.status}`)}
                    {item.status === 'uploading' || item.status === 'relaying' ? ` · ${progress}%` : ''}
                  </Text.Caption>
                </ItemDetails>
              </Row>
              <ProgressBar
                label={t(transfer ? 'transfers.itemProgress' : 'uploads.itemProgress', { name: item.name })}
                value={progress}
              />
              {cleanup ? (
                <Text.Caption color={colors.error.default}>{t('transfers.cleanupPending')}</Text.Caption>
              ) : null}
              {error ? <Text.Caption color={colors.error.default}>{error}</Text.Caption> : null}
              {note ? <Text.Caption color={colors.text.secondary}>{note}</Text.Caption> : null}
              {(canCancel || canRetry) && (
                <ItemActions>
                  {canCancel && (
                    <Button
                      variant="secondary"
                      size="small"
                      accessibilityLabel={t(transfer ? 'transfers.cancel' : 'uploads.cancel', { name: item.name })}
                      onPress={() => props.onCancel(item.id)}
                    >
                      {t('cancel')}
                    </Button>
                  )}
                  {canRetry && (
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={props.uploading}
                      accessibilityLabel={t(transfer ? 'transfers.retry' : 'uploads.retry', { name: item.name })}
                      onPress={() => props.onRetry(item.id)}
                    >
                      {t(cleanup ? 'transfers.retryCleanup' : 'retry')}
                    </Button>
                  )}
                </ItemActions>
              )}
            </QueueItemContainer>
          );
        })}
      </CompactStack>
      {pageCount > 1 ? (
        <PageActions>
          <Button
            variant="secondary"
            size="small"
            disabled={currentPage === 0}
            onPress={() => setPage(Math.max(0, currentPage - 1))}
          >
            {t('uploads.previous')}
          </Button>
          <Text.Caption color={theme.colors.text.secondary}>
            {t('uploads.page', { current: currentPage + 1, total: pageCount })}
          </Text.Caption>
          <Button
            variant="secondary"
            size="small"
            disabled={currentPage === pageCount - 1}
            onPress={() => setPage(Math.min(pageCount - 1, currentPage + 1))}
          >
            {t('uploads.next')}
          </Button>
        </PageActions>
      ) : null}
    </>
  );
};
