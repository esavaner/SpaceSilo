import { useEffect, useRef } from 'react';
import { Button, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { FileUploadCollisionModal } from '@/components/modals/FileUploadCollision.modal';
import { FileUploadDetailsModal } from '@/components/modals/FileUploadDetails.modal';
import { useFileUpload } from '@/providers/FileUploadProvider';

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

export const FileUploadStatusBanner = () => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const { items, hasActiveUploads, uploadedCount } = useFileUpload();
  const hasFailures = items.some((item) => item.status === 'failed');
  if ((!hasActiveUploads && !hasFailures) || items.length === 0) return null;
  const progress = Math.round((uploadedCount / items.length) * 100);

  return (
    <Banner accessibilityLiveRegion="polite">
      <BannerDetails>
        <Text.M weight={600}>
          {t('files.upload.summary.progress', { uploaded: uploadedCount, total: items.length })}
        </Text.M>
        <ProgressTrack
          accessibilityRole="progressbar"
          accessibilityLabel={t('files.upload.summary.label')}
          accessibilityValue={{ min: 0, max: items.length, now: uploadedCount }}
        >
          <ProgressFill $progress={progress} />
        </ProgressTrack>
      </BannerDetails>
      <Button size="small" variant="secondary" onPress={() => openModal(<FileUploadDetailsModal />)}>
        {t('files.upload.summary.details')}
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
