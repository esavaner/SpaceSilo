import { SecondaryText } from '../layout';
import { useEffect, useState } from 'react';
import { Button, Modal, ModalButtons, ModalTitle, Select, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import {
  listDeviceMediaAlbums,
  requestDeviceMediaPermission,
  type DeviceMediaSourceAlbum,
} from '@/lib/device-media-library';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';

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
    <Modal closeLabel={t('close')} accessibilityLabel={t('sync.addAlbum')}>
      <ModalTitle>{t('sync.addAlbum')}</ModalTitle>
      <SecondaryText>{t('sync.album.help')}</SecondaryText>
      {!destinationBound ? <SecondaryText>{t('sync.album.signIn')}</SecondaryText> : null}
      {!permissionGranted && !loadingAlbums ? (
        <>
          <SecondaryText>{t('sync.album.permission')}</SecondaryText>
          <Button
            onPress={() => {
              void requestDeviceMediaPermission().then(loadAlbums);
            }}
          >
            {t('phone.permission.allow')}
          </Button>
        </>
      ) : (
        <Select
          label={t('sync.album.source')}
          closeLabel={t('close')}
          value={sourceAlbumId}
          onValueChange={setSourceAlbumId}
          placeholder={loadingAlbums ? t('loading') : t('sync.album.choose')}
          options={sourceAlbums.map((album) => ({
            value: album.id,
            label: album.assetCount
              ? t('sync.album.count', { album: album.title, count: album.assetCount })
              : album.title,
          }))}
          disabled={loadingAlbums || sourceAlbums.length === 0}
        />
      )}
      {!destination.isAlbumsPending && destination.albums.length === 0 ? (
        <SecondaryText>{t('sync.album.empty')}</SecondaryText>
      ) : null}
      <GalleryAlbumTreePicker
        albums={destination.albums}
        label={t('sync.album.target')}
        value={destination.requestedAlbumId}
        onValueChange={(albumId) => destination.setRequestedAlbumId(albumId ?? '')}
        loading={destination.isAlbumsPending}
        disabled={!destinationBound}
        emptyLabel={t('sync.album.empty')}
        maxHeight={280}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
        <Button
          disabled={!destinationBound || !sourceAlbumId || !destination.requestedAlbumId || loadingAlbums}
          onPress={() => void save()}
        >
          {t('sync.album.add')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
