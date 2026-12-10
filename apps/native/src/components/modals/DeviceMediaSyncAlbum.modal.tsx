import { useEffect, useState } from 'react';
import { Button, Modal, ModalButtons, ModalTitle, Select, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import {
  listDeviceMediaAlbums,
  requestDeviceMediaPermission,
  type DeviceMediaSourceAlbum,
} from '@/lib/device-media-library';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

export const DeviceMediaSyncAlbumModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const sync = useDeviceMediaSync();
  const destination = useUploadDestination({
    initialServerId: sync.profile.serverId || undefined,
    includeAlbums: true,
    loggedInOnly: true,
    personalGroupOnly: true,
  });
  const [sourceAlbums, setSourceAlbums] = useState<DeviceMediaSourceAlbum[]>([]);
  const [sourceAlbumId, setSourceAlbumId] = useState('');
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [loadingAlbums, setLoadingAlbums] = useState(true);
  const destinationBound =
    destination.selectedServer?.id === sync.profile.serverId &&
    destination.selectedServer?.client.account?.id === sync.profile.accountId;

  const loadAlbums = async () => {
    setLoadingAlbums(true);
    const result = await listDeviceMediaAlbums();
    setPermissionGranted(result.permission.granted);
    setSourceAlbums(result.albums);
    setLoadingAlbums(false);
  };

  useEffect(() => {
    void loadAlbums();
  }, []);

  const save = async () => {
    const source = sourceAlbums.find((album) => album.id === sourceAlbumId);
    const target = destination.albums.find((album) => album.id === destination.requestedAlbumId);
    if (!source || !target) return;
    if (
      await sync.addMapping({
        sourceAlbumId: source.id,
        sourceAlbumTitle: source.title,
        targetAlbumId: target.id,
        targetAlbumName: target.name,
      })
    ) {
      closeModal();
    }
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('deviceMedia.sync.mapping.title')}>
      <ModalTitle>{t('deviceMedia.sync.mapping.title')}</ModalTitle>
      <Description>{t('deviceMedia.sync.mapping.description')}</Description>
      {!destinationBound ? <Description>{t('deviceMedia.sync.mapping.originalAccount')}</Description> : null}
      {!permissionGranted && !loadingAlbums ? (
        <>
          <Description>{t('deviceMedia.sync.mapping.permission')}</Description>
          <Button
            onPress={() => {
              void requestDeviceMediaPermission().then(loadAlbums);
            }}
          >
            {t('deviceMedia.permission.allow')}
          </Button>
        </>
      ) : (
        <Select
          label={t('deviceMedia.sync.mapping.source')}
          closeLabel={t('common.actions.close')}
          value={sourceAlbumId}
          onValueChange={setSourceAlbumId}
          placeholder={loadingAlbums ? t('common.status.loading') : t('deviceMedia.sync.mapping.chooseSource')}
          options={sourceAlbums.map((album) => ({
            value: album.id,
            label: album.assetCount
              ? t('deviceMedia.sync.mapping.sourceWithCount', { album: album.title, count: album.assetCount })
              : album.title,
          }))}
          disabled={loadingAlbums || sourceAlbums.length === 0}
        />
      )}
      <Text.Label>{t('deviceMedia.sync.mapping.target')}</Text.Label>
      {!destination.isAlbumsPending && destination.albums.length === 0 ? (
        <Description>{t('deviceMedia.sync.mapping.noTargetAlbums')}</Description>
      ) : null}
      <GalleryAlbumTreePicker
        albums={destination.albums}
        value={destination.requestedAlbumId}
        onValueChange={(albumId) => destination.setRequestedAlbumId(albumId ?? '')}
        loading={destination.isAlbumsPending}
        disabled={!destinationBound}
        emptyLabel={t('deviceMedia.sync.mapping.noTargetAlbums')}
        accessibilityContext={t('deviceMedia.sync.mapping.target')}
        maxHeight={280}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          disabled={!destinationBound || !sourceAlbumId || !destination.requestedAlbumId || loadingAlbums}
          onPress={() => void save()}
        >
          {t('deviceMedia.sync.mapping.add')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
