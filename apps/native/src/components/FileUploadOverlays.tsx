import { useEffect, useRef } from 'react';
import { Button, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { FileUploadCollisionModal } from '@/components/modals/FileUploadCollision.modal';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { UploadDetailsModal } from '@/components/modals/UploadDetails.modal';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';

const Banner = styled.View`
  position: absolute;
  left: ${theme.spacing[400]};
  right: ${theme.spacing[400]};
  bottom: ${theme.spacing[400]};
  z-index: ${theme.zIndex.banner};
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]} ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.weak};
  box-shadow: 0 4px 20px ${theme.colors.shadow.base};
`;

const BannerDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[50]};
`;

const ProgressTrack = styled.View`
  height: ${theme.spacing[100]};
  overflow: hidden;
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.medium};
`;

const ProgressFill = styled.View<{ $progress: number }>`
  width: ${({ $progress }) => `${$progress}%`};
  height: 100%;
  background-color: ${theme.colors.primary.default};
`;

export const UploadStatusBanner = () => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const items = [...files.items, ...device.items];
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;
  const hasFailures = items.some((item) => item.status === 'failed');
  if ((!hasActiveUploads && !hasFailures) || items.length === 0) return null;
  const completed =
    files.items.filter((item) => item.status === 'uploaded' || item.status === 'skipped').length +
    device.completedCount;
  const progress = Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length);

  return (
    <Banner accessibilityLiveRegion="polite">
      <BannerDetails>
        <Text.M weight={600}>{t('uploads.summary.progress', { completed, total: items.length, progress })}</Text.M>
        <ProgressTrack
          accessibilityRole="progressbar"
          accessibilityLabel={t('uploads.summary.label')}
          accessibilityValue={{ min: 0, max: 100, now: progress }}
        >
          <ProgressFill $progress={progress} />
        </ProgressTrack>
      </BannerDetails>
      <Button size="small" variant="secondary" onPress={() => openModal(<UploadDetailsModal />)}>
        {t('uploads.summary.details')}
      </Button>
    </Banner>
  );
};

export const FileUploadCollisionHost = () => {
  const { openModal, closeModal } = useModal();
  const { collision, resolveCollision } = useFileUpload();
  const openedCollision = useRef<string | null>(null);

  useEffect(() => {
    if (!collision) {
      openedCollision.current = null;
      return;
    }
    if (openedCollision.current === collision.id) return;
    openedCollision.current = collision.id;
    openModal(
      <FileUploadCollisionModal
        collision={collision}
        onResolve={(action) => {
          resolveCollision(collision.id, action);
          closeModal();
        }}
      />
    );
  }, [closeModal, collision, openModal, resolveCollision]);

  return null;
};
