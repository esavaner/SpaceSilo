import { SecondaryText } from '../layout';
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
  const destination = useUploadDestination({
    includeAlbums: true,
    loggedInOnly: true,
    personalGroupOnly: true,
  });

  const chooseDestination = () => {
    if (!destination.selectedServer || !destination.targetGroup) return;
    onSelect({
      serverId: destination.selectedServer.id,
      ...(destination.requestedAlbumId ? { albumId: destination.requestedAlbumId } : {}),
    });
    closeModal();
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('deviceMedia.upload.destination.title')}>
      <ModalTitle>{t('deviceMedia.upload.destination.title')}</ModalTitle>
      <SecondaryText>{t('deviceMedia.upload.destination.description')}</SecondaryText>
      <UploadDestinationFields
        destination={destination}
        groupRequired={t('deviceMedia.upload.destination.noPersonalGroup')}
        includeAlbums
        showGroupSelect={false}
        albumLabel={t('album')}
        noAlbum={t('noAlbum')}
        noAlbumDescription={t('deviceMedia.upload.destination.noAlbumDescription')}
        albumLoadFailed={t('deviceMedia.upload.destination.loadAlbumsFailure')}
        albumMaxHeight={260}
      />

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
        <Button
          onPress={chooseDestination}
          disabled={!destination.selectedServer || !destination.targetGroup || destination.isAlbumsPending}
        >
          {t('continue')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
