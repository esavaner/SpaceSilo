import { SecondaryText } from '../layout';
import { useState } from 'react';
import { useModal } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useTranslation } from 'react-i18next';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';

type DeviceMediaUploadDestinationModalProps = {
  onSelect: (target: { serverId: string; albumId?: string }) => void;
};

export const DeviceMediaUploadDestinationModal = ({ onSelect }: DeviceMediaUploadDestinationModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const [submitted, setSubmitted] = useState(false);
  const destination = useUploadDestination({
    includeAlbums: true,
    deviceMedia: true,
  });

  const chooseDestination = () => {
    setSubmitted(true);
    if (!destination.selectedServer || !destination.targetGroup || destination.isAlbumsPending) return;
    onSelect({
      serverId: destination.selectedServer.id,
      ...(destination.requestedAlbumId ? { albumId: destination.requestedAlbumId } : {}),
    });
    closeModal();
  };

  return (
    <FormModal
      title={t('phone.upload.title')}
      confirmLabel={t('continue')}
      confirmDisabled={Boolean(destination.targetGroup) && destination.isAlbumsPending}
      onConfirm={chooseDestination}
    >
      <SecondaryText>{t('phone.upload.help')}</SecondaryText>
      <UploadDestinationFields
        destination={destination}
        submitted={submitted}
        groupRequired={t('phone.upload.noGroup')}
      />
    </FormModal>
  );
};
