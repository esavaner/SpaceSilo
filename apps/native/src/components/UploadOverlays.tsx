import { useEffect, useRef } from 'react';
import { Button, ProgressBar, Text, theme, useModal } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { UploadCollisionModal } from '@/components/modals/UploadCollision.modal';
import { useFileUpload } from '@/providers/FileUploadProvider';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';
import { UploadDetailsModal } from '@/components/modals/UploadDetails.modal';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import type { DeviceMediaUploadCollision } from '@/providers/DeviceMediaUploadProvider';
import { getUploadSummary } from '@/utils/upload-summary';
import { partitionDeviceMediaUploadItems } from '@/utils/device-media-upload-state';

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

export const UploadStatusBanner = () => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const deviceItems = partitionDeviceMediaUploadItems(device.items).manual;
  const items = [...files.items, ...deviceItems];
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;
  const hasFailures = items.some((item) => item.status === 'failed');
  if ((!hasActiveUploads && !hasFailures) || items.length === 0) return null;
  const { completed, progress, total } = getUploadSummary(items);

  return (
    <Banner accessibilityLiveRegion="polite">
      <BannerDetails>
        <Text.M weight={600}>{t('uploads.summary.progress', { completed, total, progress })}</Text.M>
        <ProgressBar label={t('uploads.summary.label')} value={progress} />
      </BannerDetails>
      <Button size="small" variant="secondary" onPress={() => openModal(<UploadDetailsModal />)}>
        {t('uploads.summary.details')}
      </Button>
    </Banner>
  );
};

type UploadCollision = FileUploadCollision | DeviceMediaUploadCollision;

const useUploadCollisionHost = (
  collision: UploadCollision | null,
  resolveCollision: (id: string, action: UploadConflict | 'cancel') => void
) => {
  const { openModal, closeModal } = useModal();
  const openedCollision = useRef<string | null>(null);

  useEffect(() => {
    if (!collision) {
      openedCollision.current = null;
      return;
    }
    if (openedCollision.current === collision.id) return;
    openedCollision.current = collision.id;
    openModal(
      <UploadCollisionModal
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

export const UploadCollisionHost = () => {
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  useUploadCollisionHost(files.collision, files.resolveCollision);
  useUploadCollisionHost(device.collision, device.resolveCollision);
  return null;
};
