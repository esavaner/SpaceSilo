import { SecondaryText } from '../layout';
import { useState } from 'react';
import { Button, Modal, ModalButtons, ModalTitle, useModal } from '@repo/shared/native';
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
    loggedInOnly: true,
    personalGroupOnly: true,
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
    <Modal closeLabel={t('close')} accessibilityLabel={t('phone.upload.title')}>
      <ModalTitle>{t('phone.upload.title')}</ModalTitle>
      <SecondaryText>{t('phone.upload.help')}</SecondaryText>
      <UploadDestinationFields
        destination={destination}
        submitted={submitted}
        groupRequired={t('phone.upload.noGroup')}
        includeAlbums
        showGroupSelect={false}
        albumLabel={t('album')}
        noAlbum={t('albums.noneSelected')}
        noAlbumDescription={t('phone.upload.noAlbum')}
        albumLoadFailed={t('phone.upload.loadFailed')}
        albumMaxHeight={260}
      />

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
        <Button onPress={chooseDestination} disabled={Boolean(destination.targetGroup) && destination.isAlbumsPending}>
          {t('continue')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
