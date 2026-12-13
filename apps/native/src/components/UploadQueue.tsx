import { Button, Icon, ProgressBar, Text, theme, useThemeColors } from '@repo/shared/native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadItem } from '@/providers/DeviceMediaUploadProvider';
import type { FileUploadItem } from '@/providers/FileUploadProvider';
import { fileSize } from '@/utils/common';
import { syncErrorText } from '@/utils/device-media-sync-text';

type UploadQueueProps =
  | {
      items: FileUploadItem[];
      kind: 'file';
      onCancel: (id: string) => void;
      onRetry: (id: string) => void;
      pageSize?: number;
      uploading: boolean;
    }
  | {
      items: DeviceMediaUploadItem[];
      kind: 'device';
      onCancel: (id: string) => void;
      onRetry: (id: string) => void;
      pageSize?: number;
      uploading: boolean;
    };

type QueueItem = {
  canCancel: boolean;
  canRetry: boolean;
  error?: string;
  id: string;
  kind: 'file' | 'device';
  name: string;
  note?: string;
  progress: number;
  size?: number;
  status: string;
};

const Queue = styled.View`
  gap: ${theme.spacing[200]};
`;

const QueueItemContainer = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  background-color: ${theme.colors.surface.weak};
`;

const ItemHeader = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const ItemDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[50]};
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
  const items: QueueItem[] =
    props.kind === 'file'
      ? props.items.slice(pageStart, pageEnd).map((item) => ({
          id: item.id,
          kind: 'file',
          name: item.name,
          size: item.size,
          progress: item.progress,
          status: item.status,
          error: item.error,
          note: item.warning,
          canCancel: ['queued', 'checking', 'collision', 'uploading'].includes(item.status),
          canRetry: item.status === 'failed' || item.status === 'canceled',
        }))
      : props.items.slice(pageStart, pageEnd).map((item) => ({
          id: item.id,
          kind: 'device',
          name: item.name,
          size: item.size,
          progress: item.progress,
          status: item.status,
          error: item.error && syncErrorText(t, item.error),
          note: item.placement === 'not-in-target-album' ? t('deviceMedia.upload.queue.notInTargetAlbum') : undefined,
          canCancel: ['queued', 'hashing', 'checking', 'collision', 'uploading', 'suspended'].includes(item.status),
          canRetry: item.status === 'failed',
        }));

  const statusColor = (status: string) => {
    if (status === 'uploaded') return colors.success.default;
    if (status === 'failed') return colors.error.default;
    return colors.text.secondary;
  };

  return (
    <>
      <Queue accessibilityLabel={t('uploadQueue')}>
        {items.map((item) => {
          const progress = Math.max(0, Math.min(100, item.progress));
          const color = statusColor(item.status);
          return (
            <QueueItemContainer key={item.id}>
              <ItemHeader>
                {item.status === 'uploaded' ? (
                  <Icon.CircleCheck size={18} color={color} aria-hidden />
                ) : item.status === 'failed' ? (
                  <Icon.TriangleExclamationPoint size={18} color={color} aria-hidden />
                ) : item.status === 'skipped' ? (
                  <Icon.Info size={18} color={color} aria-hidden />
                ) : item.kind === 'device' ? (
                  <Icon.Image size={18} color={color} aria-hidden />
                ) : (
                  <Icon.FileText size={18} color={color} aria-hidden />
                )}
                <ItemDetails>
                  <Text.M numberOfLines={1}>{item.name}</Text.M>
                  <Text.Caption color={color}>
                    {typeof item.size === 'number' ? `${fileSize(item.size)} · ` : ''}
                    {t(`uploads.queue.status.${item.status}`)}
                    {item.status === 'uploading' ? ` · ${progress}%` : ''}
                  </Text.Caption>
                </ItemDetails>
              </ItemHeader>
              <ProgressBar label={t('uploads.queue.progress', { name: item.name })} value={progress} />
              {item.error ? <Text.Caption color={colors.error.default}>{item.error}</Text.Caption> : null}
              {item.note ? <Text.Caption color={colors.text.secondary}>{item.note}</Text.Caption> : null}
              {(item.canCancel || item.canRetry) && (
                <ItemActions>
                  {item.canCancel && (
                    <Button
                      variant="secondary"
                      size="small"
                      accessibilityLabel={t('uploads.queue.cancel', { name: item.name })}
                      onPress={() => props.onCancel(item.id)}
                    >
                      {t('cancel')}
                    </Button>
                  )}
                  {item.canRetry && (
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={props.uploading}
                      accessibilityLabel={t('uploads.queue.retry', { name: item.name })}
                      onPress={() => props.onRetry(item.id)}
                    >
                      {t('retry')}
                    </Button>
                  )}
                </ItemActions>
              )}
            </QueueItemContainer>
          );
        })}
      </Queue>
      {pageCount > 1 ? (
        <PageActions>
          <Button
            variant="secondary"
            size="small"
            disabled={currentPage === 0}
            onPress={() => setPage(Math.max(0, currentPage - 1))}
          >
            {t('uploads.queue.previous')}
          </Button>
          <Text.Caption color={theme.colors.text.secondary}>
            {t('uploads.queue.page', { current: currentPage + 1, total: pageCount })}
          </Text.Caption>
          <Button
            variant="secondary"
            size="small"
            disabled={currentPage === pageCount - 1}
            onPress={() => setPage(Math.min(pageCount - 1, currentPage + 1))}
          >
            {t('uploads.queue.next')}
          </Button>
        </PageActions>
      ) : null}
    </>
  );
};
