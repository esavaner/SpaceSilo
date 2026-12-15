import { SecondaryText } from '../layout';
import { useState } from 'react';
import { Button, InputInfo, Modal, ModalButtons, ModalTitle, Select, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import { PermissionNotice } from '@/components/PermissionNotice';
import { useForegroundValue } from '@/hooks/useForegroundValue';
import { listDeviceMediaAlbums } from '@/lib/device-media-library';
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
  const library = useForegroundValue(listDeviceMediaAlbums);
  const sourceAlbums = library?.albums ?? [];
  const loadingAlbums = library === undefined;
  const [sourceAlbumId, setSourceAlbumId] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const source = sourceAlbums.find((album) => album.id === sourceAlbumId);
  const target = destination.albums.find((album) => album.id === destination.requestedAlbumId);
  const destinationBound =
    destination.selectedServer?.id === sync.profile.serverId &&
    destination.selectedServer?.client.account?.id === sync.profile.accountId;

  const save = async () => {
    setSubmitted(true);
    if (!destinationBound || !source || !target) return;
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
      {library === null ? (
        <SecondaryText>{t('phone.accessFailed')}</SecondaryText>
      ) : library && !library.permission.granted ? (
        <PermissionNotice description={t('sync.album.permission')} />
      ) : (
        <Select
          label={t('sync.album.source')}
          error={
            submitted && !source && !loadingAlbums
              ? t(sourceAlbums.length ? 'sync.album.choose' : 'sync.album.noSource')
              : undefined
          }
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
          disabled={loadingAlbums}
          noOptionsLabel={t('sync.album.noSource')}
        />
      )}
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
      {!destination.isAlbumsPending &&
        !target &&
        (submitted ? (
          <InputInfo error>{t(destination.albums.length ? 'sync.album.chooseTarget' : 'sync.album.empty')}</InputInfo>
        ) : !destination.albums.length ? (
          <SecondaryText>{t('sync.album.empty')}</SecondaryText>
        ) : null)}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
        <Button onPress={() => void save()} disabled={!destinationBound}>
          {t('sync.album.add')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
