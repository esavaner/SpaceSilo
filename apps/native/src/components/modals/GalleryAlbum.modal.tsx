import { CompactStack, SecondaryText } from '../layout';
import {
  formatSelectionCount,
  placeInAlbum,
  trashGallerySelection,
  type GallerySelectionActionResult,
} from '@/utils/gallery-actions';
import { galleryLists, invalidateServerQueries, invalidateTrash } from '@/utils/list-state';
import { toast } from '@/lib/toast';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getShelfKey, type ShelfListItem } from '@/hooks/useShelfList';
import { useShelfDestination } from '@/hooks/useShelfDestination';
import { useShelfAlbums } from '@/hooks/useShelfAlbums';
import { ShelfDestinationFields, ShelfDestinationStatus } from '../ShelfDestinationFields';
import { ServerErrors } from '../ServerErrors';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  buildAlbumPath,
  type AlbumChildDeletionAction,
  type AlbumResponse,
  type AlbumSearchPathItem,
} from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type TFunction } from 'i18next';
import {
  GalleryAlbumTreePicker,
  getAlbumAndDescendantIds,
  groupAlbumsByParent,
} from '@/components/gallery/GalleryAlbumTreePicker';
import { tApiErr } from '@/i18n/translate';
import { Button, Input, InputInfo, Modal, ModalButtons, Select, useModal } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';

type GalleryItem = {
  id: string;
  serverId: string;
  shelfId: string;
};

type SelectedAlbum = GalleryItem & {
  parentAlbumId?: string | null;
};

const reportSelectionFailure = (
  t: TFunction,
  result: GallerySelectionActionResult,
  key: string,
  shelf: string,
  server: string
) => {
  const itemCount = formatSelectionCount(t, result.failedPhotos, result.failedAlbums);
  if (!itemCount) return;
  const reason = [...new Set(result.errors.map((error) => tApiErr(t, error)))].join(' ');
  toast.error('gallerySelectionFailed', t(key, { itemCount, shelf, server, reason }));
};

type SelectionProps = {
  selectedPhotos: GalleryItem[];
  selectedAlbums: SelectedAlbum[];
  onCompleted: (result: GallerySelectionActionResult) => void;
};

type GalleryCreateAlbumModalProps = SelectionProps & {
  shelves: ShelfListItem[];
  parentAlbum: (GalleryItem & AlbumSearchPathItem) | null;
};

export const GalleryCreateAlbumModal = ({
  shelves,
  parentAlbum,
  selectedPhotos,
  selectedAlbums,
  onCompleted,
}: GalleryCreateAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const sources = [...selectedPhotos, ...selectedAlbums];
  if (parentAlbum) sources.push(parentAlbum);
  const source = sources[0];
  const sourceKeys = new Set(sources.map(getShelfKey));
  const destination = useShelfDestination(
    source
      ? {
          current: source,
          shelves: shelves.filter((shelf) => sourceKeys.size === 1 && sourceKeys.has(getShelfKey(shelf))),
        }
      : undefined
  );
  const { targetShelf: selectedShelf, selectedServer } = destination;
  const [selectedParentId, setSelectedParentId] = useState<string | null>(parentAlbum?.id ?? null);
  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const title = t(parentAlbum ? 'albums.createSub' : 'albums.create');
  const description = selectionCount
    ? t('albums.selectionHelp', { itemCount: selectionCount })
    : parentAlbum
      ? t('albums.subHelp', { name: parentAlbum.name })
      : t('albums.createHelp');

  const { albums, albumsError, isLoadingAlbums } = useShelfAlbums(selectedServer, selectedShelf?.id);

  const albumContext = selectedShelf
    ? [selectedShelf.name, selectedServer?.label].filter(Boolean).join(' · ')
    : undefined;
  const currentParentId = selectedShelf && parentAlbum ? parentAlbum.id : null;
  const selectedAlbumIds = selectedAlbums.map((album) => album.id);
  const disabledDestinationIds = selectedAlbumIds.length
    ? getAlbumAndDescendantIds(groupAlbumsByParent(albums), selectedAlbumIds)
    : null;
  const selectedParentExists =
    !selectedParentId ||
    (!disabledDestinationIds?.has(selectedParentId) &&
      (albums.some((album) => album.id === selectedParentId && album.shelfId === selectedShelf?.id) ||
        (isLoadingAlbums && currentParentId === selectedParentId)));
  const validSelectedParentId = selectedParentExists ? selectedParentId : null;

  useEffect(() => {
    setSelectedParentId(currentParentId);
  }, [currentParentId, selectedShelf?.id, selectedShelf?.serverId]);

  useEffect(() => {
    if (selectedShelf && !isLoadingAlbums && !selectedParentExists) setSelectedParentId(null);
  }, [selectedShelf, isLoadingAlbums, selectedParentExists, selectedParentId]);

  const { mutate: createAlbum, isPending } = useMutation({
    mutationFn: async ({ server, shelfId }: { server: ServerConnectionWithClient; shelfId: string }) => {
      const photoIds = selectedPhotos.map((photo) => photo.id);
      const createdAlbum = await server.client.album.create({
        name: name.trim(),
        shelfId,
        parentId: validSelectedParentId,
        photoIds,
      });
      const result = await placeInAlbum(server.client.album, createdAlbum.id, selectedAlbums, photoIds, 'create');
      return { album: createdAlbum, result };
    },
    onSuccess: ({ album, result }, { server }) => {
      invalidateServerQueries(queryClient, server.id, galleryLists);

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      toast.success(
        'albumSaved',
        completedCount
          ? t('albums.createdWithItems', { name: album.name, itemCount: completedCount })
          : parentAlbum
            ? t('albums.subCreated')
            : t('albums.created')
      );

      reportSelectionFailure(t, result, 'gallery.organizeFailed', selectedShelf?.name ?? '', server.label);

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error('albumSaveFailed', tApiErr(t, error, 'albums.createFailed'));
    },
  });

  const submit = () => {
    setSubmitted(true);
    if (!selectedServer || !selectedShelf || !name.trim() || isLoadingAlbums || albumsError || isPending) return;
    createAlbum({ server: selectedServer, shelfId: selectedShelf.id });
  };

  return (
    <FormModal
      title={selectionCount ? t('albums.fromSelection') : title}
      message={description}
      confirmLabel={title}
      confirmDisabled={isLoadingAlbums || Boolean(albumsError)}
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={submit}
    >
      <CompactStack>
        <ServerErrors errors={destination.shelfErrors} />
        {source ? (
          albumContext && <SecondaryText>{albumContext}</SecondaryText>
        ) : (
          <ShelfDestinationFields destination={destination} />
        )}
        {selectedShelf && !selectedServer ? (
          <InputInfo error>{t('albums.noShelves')}</InputInfo>
        ) : (
          <ShelfDestinationStatus
            destination={destination}
            submitted={submitted}
            shelfRequired={t('albums.noShelves')}
          />
        )}
      </CompactStack>

      <Input
        label={t('albums.name')}
        value={name}
        onChangeText={setName}
        placeholder={parentAlbum ? t('albums.subName') : t('albums.name')}
        error={submitted && !name.trim() ? t('albums.nameRequired') : undefined}
        onSubmitEditing={submit}
        autoFocus
      />

      {selectedShelf && selectedServer && (
        <GalleryAlbumTreePicker
          error={albumsError}
          albums={albums}
          label={t('albums.parent')}
          value={validSelectedParentId}
          onValueChange={setSelectedParentId}
          disabledAlbumIds={selectedAlbumIds}
          rootOption={{
            label: selectionCount ? t('albums.topLevel') : t('albums.noParent'),
            description: t('albums.rootHelp'),
          }}
          loading={isLoadingAlbums}
          disabled={isPending}
          accessibilityContext={albumContext}
        />
      )}
    </FormModal>
  );
};

type GalleryManageAlbumModalProps = {
  mode: 'rename' | 'move';
  server: ServerConnectionWithClient;
  album: AlbumSearchPathItem & { shelfId: string; shelfName: string; parentId?: string };
  onRenamed: (album: AlbumResponse) => void;
  onMoved: (album: AlbumResponse, parentPath: AlbumSearchPathItem[]) => void;
};

export const GalleryManageAlbumModal = ({ mode, server, album, onRenamed, onMoved }: GalleryManageAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const isRename = mode === 'rename';
  const [name, setName] = useState(album.name);
  const [submitted, setSubmitted] = useState(false);
  const [selectedParentId, setSelectedParentId] = useState<string | null>(album.parentId ?? null);
  const currentParentId = album.parentId ?? null;
  const trimmedName = name.trim();
  const { albums, albumsError, isLoadingAlbums } = useShelfAlbums(server, album.shelfId, !isRename);
  const { mutate: updateAlbum, isPending } = useMutation({
    mutationFn: async () => {
      const updated = await server.client.album.update(
        album.id,
        isRename ? { name: trimmedName } : { parentId: selectedParentId }
      );
      return {
        updated,
        parentPath: isRename ? [] : buildAlbumPath(new Map(albums.map((item) => [item.id, item])), updated.parentId),
      };
    },
    onSuccess: ({ updated, parentPath }) => {
      if (isRename) onRenamed(updated);
      else onMoved(updated, parentPath);
      invalidateServerQueries(queryClient, server.id, galleryLists);
      toast.success('albumSaved', t(isRename ? 'albums.renamed' : 'albums.moved', { name: updated.name }));
      closeModal();
    },
    onError: (error) => {
      const fallbackKey = isRename ? 'albums.renameFailed' : 'albums.moveFailed';
      toast.error('albumSaveFailed', tApiErr(t, error, fallbackKey));
    },
  });
  const title = isRename ? t('albums.rename') : t('albums.move');
  const description = t(isRename ? 'albums.renameHelp' : 'albums.moveHelp', {
    name: album.name,
  });
  const nameError = !trimmedName
    ? t('albums.nameRequired')
    : trimmedName === album.name
      ? t('albums.nameUnchanged')
      : undefined;
  const parentError = selectedParentId === currentParentId ? t('albums.parentUnchanged') : undefined;
  const submit = () => {
    setSubmitted(true);
    if (isPending || (isRename ? nameError : parentError || isLoadingAlbums || albumsError)) return;
    updateAlbum();
  };

  return (
    <FormModal
      title={title}
      message={description}
      confirmLabel={title}
      confirmDisabled={!isRename && (isLoadingAlbums || Boolean(albumsError))}
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={submit}
    >
      {isRename ? (
        <Input
          label={t('albums.name')}
          value={name}
          onChangeText={setName}
          placeholder={t('albums.name')}
          error={submitted ? nameError : undefined}
          onSubmitEditing={submit}
          autoFocus
        />
      ) : (
        <CompactStack>
          {submitted && parentError && !albumsError && <InputInfo error>{parentError}</InputInfo>}
          <GalleryAlbumTreePicker
            error={albumsError}
            albums={albums}
            label={t('albums.parent')}
            value={selectedParentId}
            onValueChange={setSelectedParentId}
            excludedAlbumIds={[album.id]}
            rootOption={{
              label: t('albums.root'),
              description: t('albums.moveRoot'),
            }}
            loading={isLoadingAlbums}
            disabled={isPending}
            accessibilityContext={`${album.shelfName} · ${server.label}`}
          />
        </CompactStack>
      )}
    </FormModal>
  );
};

type ShelfSelectionProps = SelectionProps & {
  server: ServerConnectionWithClient;
  shelfId: string;
  shelfName: string;
};

export const GalleryAddToAlbumModal = ({
  server,
  shelfId,
  shelfName,
  selectedPhotos,
  selectedAlbums,
  onCompleted,
}: ShelfSelectionProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const { albums, albumsError, isLoadingAlbums } = useShelfAlbums(server, shelfId);

  const { mutate: addItems, isPending } = useMutation({
    mutationFn: (albumId: string) =>
      placeInAlbum(
        server.client.album,
        albumId,
        selectedAlbums,
        selectedPhotos.map((photo) => photo.id),
        'add'
      ),
    onSuccess: (result, albumId) => {
      invalidateServerQueries(queryClient, server.id, galleryLists);
      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      const destinationName = albums.find((album) => album.id === albumId)?.name ?? t('albums.destination');

      if (completedCount) {
        toast.success(
          'gallerySelectionSaved',
          t('albums.added', {
            itemCount: completedCount,
            albumName: destinationName,
          })
        );
      }

      reportSelectionFailure(t, result, 'gallery.organizeFailed', shelfName, server.label);

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error('albumSaveFailed', tApiErr(t, error, 'albums.addFailed'));
    },
  });

  return (
    <Modal closeLabel={t('close')} title={t('albums.add')} disableClickOutside={isPending}>
      <SecondaryText>
        {t('albums.selected', {
          itemCount: selectionCount,
          shelf: shelfName,
          server: server.label,
        })}
      </SecondaryText>

      <GalleryAlbumTreePicker
        error={albumsError}
        albums={albums}
        onValueChange={(albumId) => {
          if (albumId) addItems(albumId);
        }}
        disabledAlbumIds={selectedAlbums.map((album) => album.id)}
        loading={isLoadingAlbums}
        disabled={isPending}
        emptyLabel={t('albums.noDestinations')}
        accessibilityContext={`${shelfName} · ${server.label}`}
      />

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

type TrashProps =
  | { server: ServerConnectionWithClient; album: AlbumSearchPathItem; onDeleted: () => void }
  | (ShelfSelectionProps & { expiryWarning?: string });

export function GalleryTrashModal(props: TrashProps) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const { server } = props;
  const single = 'album' in props;
  const [action, setAction] = useState<AlbumChildDeletionAction>();
  const [submitted, setSubmitted] = useState(false);
  const { mutate, isPending } = useMutation({
    mutationFn: async (childAction: AlbumChildDeletionAction) => {
      if (single) {
        await server.client.album.remove(props.album.id, { childAction });
        return;
      }
      return trashGallerySelection(
        server.client,
        props.shelfId,
        props.selectedAlbums.map(({ id }) => id),
        props.selectedPhotos.map(({ id }) => id),
        childAction
      );
    },
    onSuccess: (result) => {
      void invalidateTrash(queryClient, { serverId: server.id, kind: 'album' });
      if (single) {
        toast.success('movedToTrash', t('albums.trashed', { name: props.album.name }));
        props.onDeleted();
      } else if (result) {
        const itemCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
        if (itemCount) toast.success('movedToTrash', t('gallery.selectionTrashed', { itemCount }));
        reportSelectionFailure(t, result, 'gallery.trashShelfFailed', props.shelfName, server.label);
        props.onCompleted(result);
      }
      closeModal();
    },
    onError: (error) =>
      toast.error('trashFailed', tApiErr(t, error, single ? 'albums.deleteFailed' : 'gallery.selectionFailed')),
  });

  const message = single
    ? t('albums.deleteHelp', { name: props.album.name })
    : [
        t('albums.trashHelp', {
          itemCount: formatSelectionCount(t, props.selectedPhotos.length, props.selectedAlbums.length),
          shelf: props.shelfName,
          server: server.label,
        }),
        props.expiryWarning,
      ]
        .filter(Boolean)
        .join('\n\n');

  return (
    <FormModal
      title={t(single ? 'albums.delete' : 'albums.trashSelection')}
      message={message}
      disableClickOutside={isPending}
      loading={isPending}
      confirmLabel={t(single ? 'albums.trash' : 'trash.move')}
      destructive
      onConfirm={() => {
        setSubmitted(true);
        if (action && !isPending) mutate(action);
      }}
    >
      <CompactStack>
        <Select
          label={t('albums.subalbums')}
          placeholder={t('albums.chooseAction')}
          error={submitted && !action ? t('albums.chooseAction') : undefined}
          closeLabel={t('close')}
          value={action}
          disabled={isPending}
          options={[
            { label: t('albums.moveSubs'), value: 'move-to-parent' },
            { label: t('albums.deleteSubs'), value: 'delete-recursively' },
          ]}
          onValueChange={(next) => setAction(next as AlbumChildDeletionAction)}
        />
        <SecondaryText>{t('albums.photoSafety')}</SecondaryText>
      </CompactStack>
    </FormModal>
  );
}
