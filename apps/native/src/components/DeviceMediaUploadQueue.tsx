import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { fileSize } from '@/utils/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadItem, DeviceMediaUploadStatus } from '@/providers/DeviceMediaUploadProvider';

type DeviceMediaUploadQueueProps = {
  items: DeviceMediaUploadItem[];
  uploading: boolean;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
};

const Queue = styled.View`
  gap: ${theme.spacing[200]};
`;

const QueueItem = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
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

const ProgressTrack = styled.View`
  overflow: hidden;
  width: 100%;
  height: ${theme.spacing[100]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.medium};
`;

const ProgressFill = styled.View<{ $progress: number }>`
  width: ${({ $progress }) => `${$progress}%`};
  height: 100%;
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.primary.default};
`;

export const DeviceMediaUploadQueue = ({ items, uploading, onCancel, onRetry }: DeviceMediaUploadQueueProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  if (items.length === 0) return null;

  const statusColor = (status: DeviceMediaUploadStatus) => {
    if (status === 'uploaded') return colors.text.success;
    if (status === 'skipped') return colors.text.secondary;
    if (status === 'failed') return colors.text.danger;
    return colors.text.secondary;
  };

  return (
    <Queue accessibilityLabel={t('uploads.queue.label')}>
      {items.map((item) => {
        const canCancel =
          item.status === 'queued' ||
          item.status === 'hashing' ||
          item.status === 'checking' ||
          item.status === 'collision' ||
          item.status === 'uploading' ||
          item.status === 'suspended';
        const canRetry = item.status === 'failed';
        const status = t(`uploads.queue.status.${item.status}`);
        const progress = Math.max(0, Math.min(100, item.progress));
        return (
          <QueueItem key={item.id}>
            <ItemHeader>
              {item.status === 'uploaded' ? (
                <Icon.CircleCheck size={18} color={statusColor(item.status)} aria-hidden />
              ) : item.status === 'failed' ? (
                <Icon.TriangleExclamationPoint size={18} color={statusColor(item.status)} aria-hidden />
              ) : item.status === 'skipped' ? (
                <Icon.Info size={18} color={statusColor(item.status)} aria-hidden />
              ) : (
                <Icon.Image size={18} color={statusColor(item.status)} aria-hidden />
              )}
              <ItemDetails>
                <Text.M numberOfLines={1}>{item.name}</Text.M>
                <Text.Caption color={statusColor(item.status)}>
                  {typeof item.size === 'number' ? `${fileSize(item.size)} · ` : ''}
                  {status}
                  {item.status === 'uploading' ? ` · ${progress}%` : ''}
                </Text.Caption>
              </ItemDetails>
            </ItemHeader>
            <ProgressTrack
              accessibilityRole="progressbar"
              accessibilityLabel={t('uploads.queue.progress', { name: item.name })}
              accessibilityValue={{ min: 0, max: 100, now: progress }}
            >
              <ProgressFill $progress={progress} />
            </ProgressTrack>
            {item.error ? <Text.Caption color={colors.text.danger}>{item.error}</Text.Caption> : null}
            {item.placement === 'not-in-target-album' ? (
              <Text.Caption color={colors.text.secondary}>
                {t('deviceMedia.upload.queue.notInTargetAlbum')}
              </Text.Caption>
            ) : null}
            {(canCancel || canRetry) && (
              <ItemActions>
                {canCancel && (
                  <Button
                    variant="secondary"
                    size="small"
                    accessibilityLabel={t('uploads.queue.cancel', { name: item.name })}
                    onPress={() => onCancel(item.id)}
                  >
                    {t('common.actions.cancel')}
                  </Button>
                )}
                {canRetry && (
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={uploading}
                    accessibilityLabel={t('uploads.queue.retry', { name: item.name })}
                    onPress={() => onRetry(item.id)}
                  >
                    {t('common.actions.retry')}
                  </Button>
                )}
              </ItemActions>
            )}
          </QueueItem>
        );
      })}
    </Queue>
  );
};
