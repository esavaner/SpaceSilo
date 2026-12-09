import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';

type DeviceMediaUploadDestinationModalProps = {
  onSelect: (target: { serverId: string; albumId?: string }) => void;
};

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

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
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('deviceMedia.upload.destination.title')}>
      <ModalTitle>{t('deviceMedia.upload.destination.title')}</ModalTitle>
      <Description>{t('deviceMedia.upload.destination.description')}</Description>
      <UploadDestinationFields
        destination={destination}
        groupRequired={t('deviceMedia.upload.destination.noPersonalGroup')}
        includeAlbums
        showGroupSelect={false}
        albumLabel={t('deviceMedia.upload.destination.album')}
        noAlbum={t('deviceMedia.upload.destination.noAlbum')}
        noAlbumDescription={t('deviceMedia.upload.destination.noAlbumDescription')}
        albumLoadFailed={t('deviceMedia.upload.destination.loadAlbumsFailure')}
        albumMaxHeight={260}
      />

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          onPress={chooseDestination}
          disabled={!destination.selectedServer || !destination.targetGroup || destination.isAlbumsPending}
        >
          {t('deviceMedia.upload.destination.continue')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
