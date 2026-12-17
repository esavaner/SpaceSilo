import { ItemDetails } from './layout';
import { Button, ProgressBar, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useQueuedCollision } from '@/components/modals/UploadCollision.modal';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { UploadDetailsModal } from '@/components/modals/UploadDetails.modal';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { getUploadResult, getUploadSummary } from '@/utils/upload-summary';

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
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.weak};
  box-shadow: 0 4px 20px ${theme.colors.shadow.base};
`;

export const UploadStatusBanner = ({ inset }: { inset: number }) => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const files = useFileUpload();
  const device = useDeviceMediaUpload();
  const items = [...files.items, ...device.manualItems];
  const hasActiveUploads = files.hasActiveUploads || device.hasActiveUploads;
  const hasFailures = items.some((item) => item.status === 'failed');
  if ((!hasActiveUploads && !hasFailures) || items.length === 0) return null;
  const summary = getUploadSummary(items);

  return (
    <Banner style={{ marginBottom: inset }} accessibilityLiveRegion="polite">
      <ItemDetails>
        {summary.inProgress ? (
          <>
            <Text.M weight={600}>{t('uploads.progress', summary)}</Text.M>
            <ProgressBar label={t('uploads.title')} value={summary.progress} />
          </>
        ) : (
          <Text.M weight={600}>{getUploadResult(t, items).message}</Text.M>
        )}
      </ItemDetails>
      <Button size="small" variant="secondary" onPress={() => openModal(<UploadDetailsModal />)}>
        {t('uploads.details')}
      </Button>
    </Banner>
  );
};

export const UploadCollisionHost = () => {
  const { currentModal } = useModal();
  const prompt = useQueuedCollision();
  return currentModal ? null : prompt;
};
