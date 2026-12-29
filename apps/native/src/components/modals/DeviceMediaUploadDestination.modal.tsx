import { useState } from 'react';
import { InputInfo, useModal } from '@repo/shared/native';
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
    if (!destination.selectedServer || !destination.targetShelf || destination.isAlbumsPending) return;
    onSelect({
      serverId: destination.selectedServer.id,
      ...(destination.requestedAlbumId ? { albumId: destination.requestedAlbumId } : {}),
    });
    closeModal();
  };

  return (
    <FormModal
      size="wide"
      title={t('phone.upload.title')}
      message={t('phone.upload.help')}
      confirmLabel={t('continue')}
      onConfirm={chooseDestination}
    >
      <UploadDestinationFields
        destination={destination}
        submitted={submitted}
        shelfRequired={t('phone.upload.noShelf')}
      />
      {submitted && destination.targetShelf && destination.isAlbumsPending && (
        <InputInfo error>{t('form.waitForOptions')}</InputInfo>
      )}
    </FormModal>
  );
};
