import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  EmptyState,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { ServerErrors } from '@/components/ServerErrors';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { ClientStatus } from '@/api/_client';

type DeviceMediaUploadDestinationModalProps = {
  onSelect: (target: { serverId: string; albumId?: string }) => void;
};

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

export const DeviceMediaUploadDestinationModal = ({ onSelect }: DeviceMediaUploadDestinationModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { servers, defaultServer } = useServerContext();
  const availableServers = servers.filter((server) => server.client.status === ClientStatus.LOGGED_IN);
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ includeAllServers: true });
  const [requestedServerId, setRequestedServerId] = useState(
    availableServers.some((server) => server.id === defaultServer?.id)
      ? (defaultServer?.id ?? '')
      : (availableServers[0]?.id ?? '')
  );
  const [requestedAlbumId, setRequestedAlbumId] = useState('');
  const selectedServerId = availableServers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (availableServers.find((server) => server.id === defaultServer?.id)?.id ?? availableServers[0]?.id ?? '');
  const selectedServer = availableServers.find((server) => server.id === selectedServerId) ?? null;
  const personalGroup =
    groups.find((group) => group.serverId === selectedServerId && group.personal && canEditGroup(group)) ?? null;

  const {
    data: albums = [],
    isPending: isAlbumsPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['device-media-upload-albums', selectedServerId, personalGroup?.id],
    queryFn: () => selectedServer!.client.album.findAll({ groupId: personalGroup!.id }),
    enabled: Boolean(selectedServer && personalGroup),
  });

  useEffect(() => {
    if (!requestedAlbumId || isAlbumsPending) return;
    if (!albums.some((album) => album.id === requestedAlbumId)) {
      setRequestedAlbumId('');
    }
  }, [albums, isAlbumsPending, requestedAlbumId]);

  const chooseDestination = () => {
    if (!selectedServer || !personalGroup) return;
    onSelect({
      serverId: selectedServer.id,
      ...(requestedAlbumId ? { albumId: requestedAlbumId } : {}),
    });
    closeModal();
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('deviceMedia.upload.destination.title')}>
      <ModalTitle>{t('deviceMedia.upload.destination.title')}</ModalTitle>
      <Description>{t('deviceMedia.upload.destination.description')}</Description>
      <ServerErrors errors={groupErrors} />

      {availableServers.length > 1 ? (
        <Select
          label={t('deviceMedia.upload.destination.server')}
          closeLabel={t('common.actions.close')}
          options={availableServers.map((server) => ({ value: server.id, label: server.label }))}
          value={selectedServerId}
          onValueChange={(serverId) => {
            setRequestedServerId(serverId);
            setRequestedAlbumId('');
          }}
        />
      ) : null}

      {personalGroup ? (
        <>
          <Text.Label>{t('deviceMedia.upload.destination.album')}</Text.Label>
          <GalleryAlbumTreePicker
            albums={albums}
            value={requestedAlbumId || null}
            onValueChange={(albumId) => setRequestedAlbumId(albumId ?? '')}
            loading={isAlbumsPending}
            rootOption={{
              label: t('deviceMedia.upload.destination.noAlbum'),
              description: t('deviceMedia.upload.destination.noAlbumDescription'),
            }}
            accessibilityContext={t('deviceMedia.upload.destination.album')}
            maxHeight={260}
          />
        </>
      ) : isGroupsLoading ? (
        <Description>{t('common.status.loading')}</Description>
      ) : (
        <EmptyState description={t('deviceMedia.upload.destination.noPersonalGroup')} />
      )}

      {albumsError ? (
        <Text.S color={theme.colors.text.danger}>{t('deviceMedia.upload.destination.loadAlbumsFailure')}</Text.S>
      ) : null}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={chooseDestination} disabled={!selectedServer || !personalGroup || isAlbumsPending}>
          {t('deviceMedia.upload.destination.continue')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
