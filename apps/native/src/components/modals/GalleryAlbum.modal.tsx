import { CompactStack, SecondaryText } from '../layout';
import {
  formatSelectionCount,
  invalidateGalleryQueries,
  placeInAlbum,
  runGallerySelectionTasks,
  type GallerySelectionActionResult,
  type GallerySelectionTask,
} from '@/utils/gallery-actions';
import { toast } from '@/lib/toast';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { useGroupAlbums } from '@/hooks/useGroupAlbums';
import { GroupDestinationFields, GroupDestinationStatus } from '../GroupDestinationFields';
import { ServerErrors } from '../ServerErrors';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  appendToGroup,
  buildAlbumPath,
  uniqueIds,
  type AlbumChildDeletionAction,
  type AlbumResponse,
  type AlbumSearchPathItem,
  type AlbumSummary,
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
  groupId: string;
};

type SelectedAlbum = GalleryItem & {
  parentAlbumId?: string | null;
};

function AlbumTrashForm({
  title,
  description,
  confirmLabel,
  isPending,
  loadingAlbums,
  error,
  onSubmit,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  isPending: boolean;
  loadingAlbums?: boolean;
  error?: unknown;
  onSubmit: (action: AlbumChildDeletionAction) => void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<AlbumChildDeletionAction>();
  const [submitted, setSubmitted] = useState(false);
  const disabled = loadingAlbums || Boolean(error);

  return (
    <FormModal
      title={title}
      message={description}
      disableClickOutside={isPending}
      loading={isPending}
      confirmDisabled={disabled}
      confirmLabel={confirmLabel}
      destructive
      onConfirm={() => {
        setSubmitted(true);
        if (action && !disabled) onSubmit(action);
      }}
    >
      {error ? (
        <InputInfo error>{tApiErr(t, error, 'albums.loadFailed')}</InputInfo>
      ) : (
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
      )}
    </FormModal>
  );
}

const reportSelectionFailure = (
  t: TFunction,
  result: GallerySelectionActionResult,
  key: string,
  group: string,
  server: string
) => {
  const itemCount = formatSelectionCount(t, result.failedPhotos, result.failedAlbums);
  if (!itemCount) return;
  const reason = [...new Set(result.errors.map((error) => tApiErr(t, error)))].join('; ');
  toast.error('gallerySelectionFailed', t(key, { itemCount, group, server, reason }));
};

type SelectionProps = {
  selectedPhotos: GalleryItem[];
  selectedAlbums: SelectedAlbum[];
  onCompleted: (result: GallerySelectionActionResult) => void;
};

type GalleryCreateAlbumModalProps = SelectionProps & {
  groups: GroupListItem[];
  parentAlbum: (GalleryItem & AlbumSearchPathItem) | null;
};

export const GalleryCreateAlbumModal = ({
  groups,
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
  const { servers } = useServerContext();
  const sources = [...selectedPhotos, ...selectedAlbums];
  if (parentAlbum) sources.push(parentAlbum);
  const source = sources[0];
  const sourceKeys = new Set(sources.map(getGroupKey));
  const destination = useGroupDestination(
    source
      ? {
          current: source,
          groups: groups.filter((group) => sourceKeys.size === 1 && sourceKeys.has(getGroupKey(group))),
        }
      : undefined
  );
  const { targetGroup: selectedGroup } = destination;
  const [selectedParentId, setSelectedParentId] = useState<string | null>(parentAlbum?.id ?? null);
  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const createAlbumCopy = selectionCount
    ? {
        title: t('albums.fromSelection'),
        description: t('albums.selectionHelp', {
          itemCount: selectionCount,
        }),
      }
    : parentAlbum
      ? {
          title: t('albums.createSub'),
          description: t('albums.subHelp', { name: parentAlbum.name }),
        }
      : {
          title: t('albums.create'),
          description: t('albums.createHelp'),
        };

  const selectedServer = servers.find((server) => server.id === selectedGroup?.serverId) ?? null;

  const { albums, albumsError, isLoadingAlbums } = useGroupAlbums(selectedServer, selectedGroup?.id);

  const albumContext = selectedGroup
    ? [selectedGroup.name, selectedServer?.label].filter(Boolean).join(' · ')
    : undefined;
  const currentParentId = selectedGroup && parentAlbum ? parentAlbum.id : null;
  const selectedAlbumIds = selectedAlbums.map((album) => album.id);
  const disabledDestinationIds = selectedAlbumIds.length
    ? getAlbumAndDescendantIds(groupAlbumsByParent(albums), selectedAlbumIds)
    : null;
  const selectedParentExists =
    !selectedParentId ||
    (!disabledDestinationIds?.has(selectedParentId) &&
      (albums.some((album) => album.id === selectedParentId && album.groupId === selectedGroup?.id) ||
        (isLoadingAlbums && currentParentId === selectedParentId)));
  const validSelectedParentId = selectedParentExists ? selectedParentId : null;

  useEffect(() => {
    setSelectedParentId(currentParentId);
  }, [currentParentId, selectedGroup?.id, selectedGroup?.serverId]);

  useEffect(() => {
    if (selectedGroup && !isLoadingAlbums && !selectedParentExists) setSelectedParentId(null);
  }, [selectedGroup, isLoadingAlbums, selectedParentExists, selectedParentId]);

  const { mutate: createAlbum, isPending } = useMutation({
    mutationFn: async ({ server, groupId }: { server: ServerConnectionWithClient; groupId: string }) => {
      const photoIds = selectedPhotos.map((photo) => photo.id);
      const createdAlbum = await server.client.album.create({
        name: name.trim(),
        groupId,
        parentId: validSelectedParentId,
        photoIds,
      });
      const result = await placeInAlbum(server.client.album, createdAlbum.id, selectedAlbums, photoIds, 'create');
      return { album: createdAlbum, result };
    },
    onSuccess: ({ album, result }) => {
      invalidateGalleryQueries(
        queryClient,
        selectedServer && (selectedPhotos.length || selectedAlbums.length)
          ? ['albums', selectedServer.id, selectedGroup?.id]
          : ['albums']
      );

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      toast.success(
        'albumSaved',
        completedCount
          ? t('albums.createdWithItems', { name: album.name, itemCount: completedCount })
          : parentAlbum
            ? t('albums.subCreated')
            : t('albums.created')
      );

      reportSelectionFailure(
        t,
        result,
        'gallery.organizeFailed',
        selectedGroup?.name ?? '',
        selectedServer?.label ?? ''
      );

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error('albumSaveFailed', tApiErr(t, error, 'albums.createFailed'));
    },
  });

  const submit = () => {
    setSubmitted(true);
    if (!selectedServer || !selectedGroup || !name.trim() || isLoadingAlbums || albumsError || isPending) return;
    createAlbum({ server: selectedServer, groupId: selectedGroup.id });
  };

  return (
    <FormModal
      title={createAlbumCopy.title}
      message={createAlbumCopy.description}
      confirmLabel={parentAlbum ? t('albums.createSub') : t('albums.create')}
      confirmDisabled={isLoadingAlbums || Boolean(albumsError)}
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={submit}
    >
      <CompactStack>
        <ServerErrors errors={destination.groupErrors} />
        {source ? (
          albumContext && <SecondaryText>{albumContext}</SecondaryText>
        ) : (
          <GroupDestinationFields destination={destination} />
        )}
        {selectedGroup && !selectedServer ? (
          <InputInfo error>{t('albums.noGroups')}</InputInfo>
        ) : (
          <GroupDestinationStatus
            destination={destination}
            submitted={submitted}
            groupRequired={t('albums.noGroups')}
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

      {selectedGroup && selectedServer && (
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
  album: Pick<AlbumResponse, 'id' | 'name' | 'groupId' | 'groupName' | 'parentId'>;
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
  const { albums, albumsError, isLoadingAlbums } = useGroupAlbums(server, album.groupId, !isRename);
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
      invalidateGalleryQueries(queryClient);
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
            accessibilityContext={`${album.groupName} · ${server.label}`}
          />
        </CompactStack>
      )}
    </FormModal>
  );
};

type GroupSelectionProps = SelectionProps & {
  server: ServerConnectionWithClient;
  groupId: string;
  groupName: string;
};

export const GalleryAddToAlbumModal = ({
  server,
  groupId,
  groupName,
  selectedPhotos,
  selectedAlbums,
  onCompleted,
}: GroupSelectionProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const { albums, albumsError, isLoadingAlbums } = useGroupAlbums(server, groupId);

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
      invalidateGalleryQueries(queryClient, ['albums', server.id, groupId]);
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

      reportSelectionFailure(t, result, 'gallery.organizeFailed', groupName, server.label);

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
          group: groupName,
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
        accessibilityContext={`${groupName} · ${server.label}`}
      />

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

const groupAlbumsForDeletion = (
  selectedAlbums: SelectedAlbum[],
  albums: AlbumSummary[],
  childAction: AlbumChildDeletionAction
) => {
  if (childAction === 'move-to-parent') {
    return selectedAlbums.map((album) => ({ rootId: album.id, albumIds: [album.id] }));
  }

  const albumById = new Map(albums.map((album) => [album.id, album]));
  const selectedIds = new Set(selectedAlbums.map((album) => album.id));
  const grouped = new Map<string, string[]>();

  for (const album of selectedAlbums) {
    const visited = new Set([album.id]);
    let rootId = album.id;
    let parentId = albumById.get(album.id)?.parentId ?? album.parentAlbumId ?? null;

    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      if (selectedIds.has(parentId)) {
        rootId = parentId;
      }
      parentId = albumById.get(parentId)?.parentId ?? null;
    }

    appendToGroup(grouped, rootId, album.id);
  }

  return [...grouped].map(([rootId, albumIds]) => ({ rootId, albumIds: uniqueIds(albumIds) }));
};

export const GalleryTrashSelectionModal = ({
  server,
  expiryWarning,
  groupId,
  groupName,
  selectedPhotos,
  selectedAlbums,
  onCompleted,
}: GroupSelectionProps & { expiryWarning?: string }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const { albums, albumsError, isLoadingAlbums } = useGroupAlbums(server, groupId);

  const { mutate: trashSelection, isPending } = useMutation({
    mutationFn: async (selectedAction: AlbumChildDeletionAction) => {
      const tasks: GallerySelectionTask[] = [];

      const photoIds = selectedPhotos.map((photo) => photo.id);
      if (photoIds.length) {
        tasks.push({ photoIds, run: () => server.client.photo.trashMany({ photoIds }) });
      }

      for (const { rootId, albumIds } of groupAlbumsForDeletion(selectedAlbums, albums, selectedAction)) {
        tasks.push({ albumIds, run: () => server.client.album.remove(rootId, { childAction: selectedAction }) });
      }

      return runGallerySelectionTasks(tasks);
    },
    onSuccess: (result) => {
      invalidateGalleryQueries(queryClient);

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      if (completedCount) {
        toast.success('movedToTrash', t('gallery.selectionTrashed', { itemCount: completedCount }));
      }

      reportSelectionFailure(t, result, 'gallery.trashGroupFailed', groupName, server.label);

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error('trashFailed', tApiErr(t, error, 'gallery.selectionFailed'));
    },
  });

  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);

  return (
    <AlbumTrashForm
      title={t('albums.trashSelection')}
      description={[
        t('albums.trashHelp', { itemCount: selectionCount, group: groupName, server: server.label }),
        expiryWarning,
      ]
        .filter(Boolean)
        .join('\n\n')}
      confirmLabel={t('trash')}
      isPending={isPending}
      loadingAlbums={isLoadingAlbums}
      error={albumsError}
      onSubmit={trashSelection}
    />
  );
};

type GalleryDeleteAlbumModalProps = {
  server: ServerConnectionWithClient;
  album: AlbumSearchPathItem;
  onDeleted: () => void;
};

export const GalleryDeleteAlbumModal = ({ server, album, onDeleted }: GalleryDeleteAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const { mutate: remove, isPending } = useMutation({
    mutationFn: (selectedAction: AlbumChildDeletionAction) =>
      server.client.album.remove(album.id, {
        childAction: selectedAction,
      }),
    onSuccess: () => {
      invalidateGalleryQueries(queryClient, ['albums'], false);
      toast.success('movedToTrash', t('albums.trashed', { name: album.name }));
      onDeleted();
      closeModal();
    },
    onError: (error) => {
      toast.error('trashFailed', tApiErr(t, error, 'albums.deleteFailed'));
    },
  });

  return (
    <AlbumTrashForm
      title={t('albums.delete')}
      description={t('albums.deleteHelp', { name: album.name })}
      confirmLabel={t('albums.trash')}
      isPending={isPending}
      onSubmit={remove}
    />
  );
};
