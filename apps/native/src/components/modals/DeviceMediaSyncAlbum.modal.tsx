import { useState } from 'react';
import { EmptyState, ErrorMessage, InputInfo, Select, useModal } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useTranslation } from 'react-i18next';
import { albumTree, GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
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
    deviceMedia: true,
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
  const loadingTarget = destination.isShelvesLoading || destination.isAlbumsPending;
  const targetError = loadingTarget
    ? t('form.waitForOptions')
    : !target && destination.albums.length
      ? t('sync.album.chooseTarget')
      : undefined;

  const save = async () => {
    setSubmitted(true);
    if (!library?.permission.granted || !source || sync.profile.enabled) return;
    if (!destinationBound || !destination.targetShelf || destination.albumsError || loadingTarget || !target) return;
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
    <FormModal
      size="wide"
      title={t('sync.addAlbum')}
      message={t('sync.album.help')}
      confirmLabel={t('sync.album.add')}
      onConfirm={save}
    >
      {library === null ? (
        <ErrorMessage>{t('phone.accessFailed')}</ErrorMessage>
      ) : library && !library.permission.granted ? (
        <PermissionNotice description={t('sync.album.permission')} />
      ) : !loadingAlbums && !sourceAlbums.length ? (
        submitted ? (
          <InputInfo error>{t('sync.album.noSource')}</InputInfo>
        ) : (
          <EmptyState description={t('sync.album.noSource')} />
        )
      ) : (
        <Select
          required
          label={t('sync.album.source')}
          error={submitted && !source && !loadingAlbums ? t('sync.album.choose') : undefined}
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
      {submitted && loadingAlbums && <InputInfo error>{t('form.waitForOptions')}</InputInfo>}
      {!destinationBound ? (
        <ErrorMessage>{t('sync.album.signIn')}</ErrorMessage>
      ) : destination.albumsError ? (
        <ErrorMessage>{t('phone.upload.loadFailed')}</ErrorMessage>
      ) : !destination.isShelvesLoading && !destination.targetShelf ? (
        submitted ? (
          <InputInfo error>{t('sync.settings.noShelf')}</InputInfo>
        ) : (
          <EmptyState description={t('sync.settings.noShelf')} />
        )
      ) : (
        <GalleryAlbumTreePicker
          validationError={submitted ? targetError : undefined}
          required
          tree={albumTree(destination.albums)}
          label={t('sync.album.target')}
          value={destination.requestedAlbumId}
          onValueChange={destination.setRequestedAlbumId}
          loading={loadingTarget}
          emptyLabel={t('sync.album.empty')}
        />
      )}
      {submitted && sync.profile.enabled && <InputInfo error>{t('sync.disableToEdit')}</InputInfo>}
    </FormModal>
  );
};
