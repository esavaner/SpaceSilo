import { toast } from '@repo/shared/native/toast';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AlbumChildDeletionAction, type AlbumResponse } from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type TFunction } from 'i18next';
import styled from 'styled-components/native';
import { GalleryAlbumTreePicker, getAlbumAndDescendantIds } from '@/components/gallery/GalleryAlbumTreePicker';
import { tApiErr } from '@/i18n/translate';
import { Button, Input, Modal, ModalButtons, ModalTitle, Select, Text, theme, useModal } from '@repo/shared/native';

const Field = styled.View`
  gap: ${theme.spacing[200]};
`;

const SecondaryText = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const Actions = styled(ModalButtons)`
  justify-content: flex-end;
`;

type AlbumParentContext = {
  id: string;
  name: string;
  serverId: string;
  groupId: string;
};

type SelectedPhoto = {
  id: string;
  serverId: string;
  groupId: string;
};

type SelectedAlbum = SelectedPhoto & {
  name: string;
  parentAlbumId?: string | null;
};

export type GallerySelectionActionResult = {
  completedPhotoIds: string[];
  completedAlbumIds: string[];
  failedPhotoIds: string[];
  failedAlbumIds: string[];
  errors: unknown[];
};

type GallerySelectionTask = {
  photoIds?: string[];
  albumIds?: string[];
  run: () => Promise<unknown>;
};

type AlbumPathItem = {
  id: string;
  name: string;
};

const formatCount = (t: TFunction, count: number, type: 'album' | 'photo') => t(`common.counts.${type}`, { count });

const formatSelectionCount = (t: TFunction, photoCount: number, albumCount: number) => {
  const photoLabel = photoCount ? formatCount(t, photoCount, 'photo') : '';
  const albumLabel = albumCount ? formatCount(t, albumCount, 'album') : '';

  if (photoLabel && albumLabel) {
    return t('gallery.selectionCountMixed', { photoCount: photoLabel, albumCount: albumLabel });
  }

  return photoLabel || albumLabel;
};

const uniqueIds = (ids: readonly string[]) => [...new Set(ids)];

const runGallerySelectionTasks = async (
  tasks: GallerySelectionTask[],
  completed: Partial<Pick<GallerySelectionActionResult, 'completedPhotoIds' | 'completedAlbumIds'>> = {}
): Promise<GallerySelectionActionResult> => {
  const completedPhotoIds = new Set(completed.completedPhotoIds);
  const completedAlbumIds = new Set(completed.completedAlbumIds);
  const failedPhotoIds = new Set<string>();
  const failedAlbumIds = new Set<string>();
  const errors: unknown[] = [];
  const settled = await Promise.allSettled(
    tasks.map(async (task) => {
      await task.run();
      return task;
    })
  );

  settled.forEach((result, index) => {
    const task = tasks[index];
    if (result.status === 'fulfilled') {
      task.photoIds?.forEach((id) => completedPhotoIds.add(id));
      task.albumIds?.forEach((id) => completedAlbumIds.add(id));
      return;
    }

    task.photoIds?.forEach((id) => failedPhotoIds.add(id));
    task.albumIds?.forEach((id) => failedAlbumIds.add(id));
    errors.push(result.reason);
  });

  return {
    completedPhotoIds: [...completedPhotoIds],
    completedAlbumIds: [...completedAlbumIds],
    failedPhotoIds: [...failedPhotoIds],
    failedAlbumIds: [...failedAlbumIds],
    errors,
  };
};

const formatSelectionErrors = (t: TFunction, errors: unknown[], fallbackKey = 'common.messages.genericError') =>
  [...new Set(errors.map((error) => tApiErr(t, error, fallbackKey)))].join('; ');

const buildAlbumPath = (albums: AlbumResponse[], albumId: string | null) => {
  const albumsById = new Map(albums.map((album) => [album.id, album]));
  const visited = new Set<string>();
  const path: AlbumPathItem[] = [];
  let currentId = albumId;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const album = albumsById.get(currentId);
    if (!album) break;
    path.push({ id: album.id, name: album.name });
    currentId = album.parentId ?? null;
  }

  return path.reverse();
};

type GalleryCreateAlbumModalProps = {
  servers: ServerConnectionWithClient[];
  groups: GroupListItem[];
  parentAlbum?: AlbumParentContext | null;
  selectedPhotos?: SelectedPhoto[];
  selectedAlbums?: SelectedAlbum[];
  onCreated?: (result: GallerySelectionActionResult) => void;
};

export const GalleryCreateAlbumModal = ({
  servers,
  groups,
  parentAlbum = null,
  selectedPhotos = [],
  selectedAlbums = [],
  onCreated,
}: GalleryCreateAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const serverIds = new Set(servers.map((server) => server.id));
  const selectedItemGroupKeys = new Set(
    [...selectedPhotos, ...selectedAlbums].map((item) => `${item.serverId}:${item.groupId}`)
  );
  const selectableGroups = [...groups]
    .filter(
      (group) =>
        serverIds.has(group.serverId) &&
        canEditGroup(group) &&
        (!parentAlbum || (group.serverId === parentAlbum.serverId && group.id === parentAlbum.groupId)) &&
        (!selectedItemGroupKeys.size ||
          (selectedItemGroupKeys.size === 1 && selectedItemGroupKeys.has(`${group.serverId}:${group.id}`)))
    )
    .sort((left, right) => {
      const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
      return personalDifference || left.name.localeCompare(right.name);
    });
  const initialGroup =
    selectableGroups.find(
      (group) =>
        (parentAlbum && group.serverId === parentAlbum.serverId && group.id === parentAlbum.groupId) ||
        (selectedItemGroupKeys.size === 1 &&
          group.serverId === (selectedPhotos[0] ?? selectedAlbums[0])?.serverId &&
          group.id === (selectedPhotos[0] ?? selectedAlbums[0])?.groupId)
    ) ?? selectableGroups[0];
  const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;
  const [selectedGroupKey, setSelectedGroupKey] = useState(initialGroup ? getGroupKey(initialGroup) : '');
  const [selectedParentId, setSelectedParentId] = useState<string | null>(parentAlbum?.id ?? null);
  const selectedPhotoCount = selectedPhotos.length;
  const selectedAlbumCount = selectedAlbums.length;
  const selectionCount = formatSelectionCount(t, selectedPhotoCount, selectedAlbumCount);
  const createAlbumCopy = selectionCount
    ? {
        title: t('gallery.albumModal.createFromSelectionTitle'),
        description: t('gallery.albumModal.createFromSelectionDescription', {
          itemCount: selectionCount,
        }),
      }
    : parentAlbum
      ? {
          title: t('gallery.albumModal.createSubalbumTitle'),
          description: t('gallery.albumModal.createSubalbumDescription', { name: parentAlbum.name }),
        }
      : {
          title: t('gallery.albumModal.createTitle'),
          description: t('gallery.albumModal.createDescription'),
        };

  const selectedGroup = selectableGroups.find((group) => getGroupKey(group) === selectedGroupKey) ?? null;
  const selectedServer = servers.find((server) => server.id === selectedGroup?.serverId) ?? null;
  const hasMultipleServers = new Set(selectableGroups.map((group) => group.serverId)).size > 1;
  const getGroupLabel = (group: GroupListItem) => {
    const parts = [group.name];
    if (group.personal) parts.push(t('common.labels.personal'));
    if (hasMultipleServers) {
      parts.push(servers.find((server) => server.id === group.serverId)?.label ?? group.serverId);
    }
    return parts.join(' · ');
  };

  const {
    data: albums = [],
    isPending: isAlbumsPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', selectedGroup?.serverId, selectedGroup?.id],
    queryFn: () => selectedServer!.client.album.findAll({ groupId: selectedGroup!.id }),
    enabled: Boolean(selectedServer && selectedGroup),
  });
  const isLoadingAlbums = Boolean(selectedServer && selectedGroup && isAlbumsPending);

  const albumContext = selectedGroup
    ? [selectedGroup.name, selectedServer?.label].filter(Boolean).join(' · ')
    : undefined;
  const selectedParentIsCurrentContext =
    Boolean(parentAlbum && selectedGroup) &&
    parentAlbum?.serverId === selectedGroup?.serverId &&
    parentAlbum?.groupId === selectedGroup?.id;
  const disabledDestinationIds = getAlbumAndDescendantIds(
    albums,
    selectedAlbums.map((album) => album.id)
  );
  const selectedParentExists =
    !selectedParentId ||
    (!disabledDestinationIds.has(selectedParentId) &&
      (albums.some((album) => album.id === selectedParentId && album.groupId === selectedGroup?.id) ||
        (isLoadingAlbums && selectedParentIsCurrentContext && parentAlbum?.id === selectedParentId)));
  const validSelectedParentId = selectedParentExists ? selectedParentId : null;

  const handleGroupChange = (groupKey: string) => {
    const nextGroup = selectableGroups.find((group) => getGroupKey(group) === groupKey);
    setSelectedGroupKey(groupKey);
    setSelectedParentId(
      parentAlbum && nextGroup && parentAlbum.serverId === nextGroup.serverId && parentAlbum.groupId === nextGroup.id
        ? parentAlbum.id
        : null
    );
  };

  useEffect(() => {
    if (!selectableGroups.some((group) => getGroupKey(group) === selectedGroupKey)) {
      setSelectedGroupKey(initialGroup ? getGroupKey(initialGroup) : '');
    }
  }, [initialGroup, selectableGroups, selectedGroupKey]);

  useEffect(() => {
    const nextParentId =
      parentAlbum &&
      selectedGroup &&
      parentAlbum.serverId === selectedGroup.serverId &&
      parentAlbum.groupId === selectedGroup.id
        ? (parentAlbum.id ?? null)
        : null;
    setSelectedParentId(nextParentId);
  }, [parentAlbum?.groupId, parentAlbum?.id, parentAlbum?.serverId, selectedGroup?.id, selectedGroup?.serverId]);

  useEffect(() => {
    if (!selectedParentId || !selectedGroup || isLoadingAlbums) {
      return;
    }

    const stillExists =
      !disabledDestinationIds.has(selectedParentId) &&
      albums.some((album) => album.id === selectedParentId && album.groupId === selectedGroup.id);
    if (!stillExists) {
      setSelectedParentId(null);
    }
  }, [albums, disabledDestinationIds, isLoadingAlbums, selectedGroup, selectedParentId]);

  const { mutate: createAlbum, isPending } = useMutation({
    mutationFn: async () => {
      const trimmedName = name.trim();

      if (!trimmedName) {
        throw new Error(t('gallery.albumModal.nameRequired'));
      }

      if (!selectedServer) {
        throw new Error(t('common.messages.selectServerFirst'));
      }
      if (!selectedGroup) {
        throw new Error(t('gallery.albumModal.groupRequired'));
      }

      const server = selectedServer;
      const createdAlbum = await server.client.album.create({
        name: trimmedName,
        groupId: selectedGroup.id,
        parentId: validSelectedParentId,
        photoIds: selectedPhotos.map((photo) => photo.id),
      });
      const result = await runGallerySelectionTasks(
        selectedAlbums.map((album) => ({
          albumIds: [album.id],
          run: () => server.client.album.update(album.id, { parentId: createdAlbum.id }),
        })),
        { completedPhotoIds: selectedPhotos.map((photo) => photo.id) }
      );

      return { album: createdAlbum, result };
    },
    onSuccess: ({ album, result }) => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      queryClient.invalidateQueries({ queryKey: ['album-search'] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats'] });
      if (selectedServer) {
        queryClient.invalidateQueries({ queryKey: ['albums', selectedServer.id, selectedGroup?.id] });
      }

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      toast.success(
        completedCount
          ? t('gallery.toasts.createAlbumWithSelectionSuccess', { name: album.name, itemCount: completedCount })
          : parentAlbum
            ? t('gallery.albumModal.subalbumCreated')
            : t('gallery.toasts.createAlbumSuccess')
      );

      const failedCount = formatSelectionCount(t, result.failedPhotoIds.length, result.failedAlbumIds.length);
      if (failedCount) {
        toast.error(
          t('gallery.toasts.organizeSelectionFailure', {
            itemCount: failedCount,
            group: selectedGroup?.name ?? '',
            server: selectedServer?.label ?? '',
            reason: formatSelectionErrors(t, result.errors),
          })
        );
      }

      onCreated?.(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'gallery.toasts.createAlbumFailure'));
    },
  });

  const submitDisabled = !selectedGroup || !name.trim() || isLoadingAlbums || Boolean(albumsError) || isPending;

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={createAlbumCopy.title}
      disableClickOutside={isPending}
    >
      <ModalTitle>{createAlbumCopy.title}</ModalTitle>
      <SecondaryText>{createAlbumCopy.description}</SecondaryText>

      <Field>
        {selectableGroups.length ? (
          <Select
            label={t('common.labels.belongsTo')}
            placeholder={t('gallery.albumModal.selectGroup')}
            closeLabel={t('common.actions.close')}
            options={selectableGroups.map((group) => ({
              value: getGroupKey(group),
              label: getGroupLabel(group),
            }))}
            value={selectedGroupKey}
            onValueChange={handleGroupChange}
            disabled={Boolean(parentAlbum) || selectedItemGroupKeys.size === 1}
          />
        ) : (
          <SecondaryText>{t('gallery.albumModal.noWritableGroups')}</SecondaryText>
        )}
      </Field>

      <Field>
        <Input
          label={t('common.labels.albumName')}
          value={name}
          onChangeText={setName}
          placeholder={parentAlbum ? t('gallery.albumModal.subalbumName') : t('common.labels.albumName')}
          autoFocus
        />
      </Field>

      <Field>
        <Text>{t('common.labels.parentAlbum')}</Text>
        {albumsError ? (
          <SecondaryText>{tApiErr(t, albumsError, 'gallery.albumModal.loadDestinationsFailure')}</SecondaryText>
        ) : (
          <GalleryAlbumTreePicker
            albums={albums}
            value={validSelectedParentId}
            onValueChange={setSelectedParentId}
            disabledAlbumIds={selectedAlbums.map((album) => album.id)}
            rootOption={{
              label: selectionCount ? t('gallery.albumModal.topLevelAlbum') : t('gallery.albumModal.noParent'),
              description: t('gallery.albumModal.rootLevelDescription'),
            }}
            loading={isLoadingAlbums}
            disabled={isPending || !selectedGroup}
            emptyLabel={t('gallery.albumModal.noAlbumsInGroup')}
            maxHeight={256}
            accessibilityContext={albumContext}
          />
        )}
      </Field>

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={() => createAlbum()} loading={isPending} disabled={submitDisabled}>
          {parentAlbum ? t('gallery.albumModal.createSubalbum') : t('gallery.albumModal.createAlbum')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

type GalleryManageAlbumModalProps = {
  mode: 'rename' | 'move';
  server: ServerConnectionWithClient;
  album: {
    id: string;
    name: string;
    groupId: string;
    groupName: string;
    parentId?: string | null;
  };
  onRenamed?: (album: AlbumResponse) => void;
  onMoved?: (album: AlbumResponse, parentPath: AlbumPathItem[]) => void;
};

export const GalleryManageAlbumModal = ({ mode, server, album, onRenamed, onMoved }: GalleryManageAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const isRename = mode === 'rename';
  const [name, setName] = useState(album.name);
  const [selectedParentId, setSelectedParentId] = useState<string | null>(album.parentId ?? null);
  const currentParentId = album.parentId ?? null;
  const trimmedName = name.trim();
  const {
    data: albums = [],
    isPending: isLoadingAlbums,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server.id, album.groupId],
    queryFn: () => server.client.album.findAll({ groupId: album.groupId }),
    enabled: !isRename,
  });
  const { mutate: updateAlbum, isPending } = useMutation({
    mutationFn: async () => {
      if (isRename) {
        if (!trimmedName) {
          throw new Error(t('gallery.albumModal.nameRequired'));
        }

        return {
          album: await server.client.album.update(album.id, { name: trimmedName }),
          parentPath: [] as AlbumPathItem[],
        };
      }

      const updatedAlbum = await server.client.album.update(album.id, { parentId: selectedParentId });
      return {
        album: updatedAlbum,
        parentPath: buildAlbumPath(albums, updatedAlbum.parentId ?? null),
      };
    },
    onSuccess: (result) => {
      if (isRename) {
        onRenamed?.(result.album);
        toast.success(t('gallery.toasts.renameAlbumSuccess', { name: result.album.name }));
      } else {
        onMoved?.(result.album, result.parentPath);
        toast.success(t('gallery.toasts.moveAlbumSuccess', { name: result.album.name }));
      }
      closeModal();
    },
    onError: (error) => {
      const fallbackKey = isRename ? 'gallery.toasts.renameAlbumFailure' : 'gallery.toasts.moveAlbumFailure';
      toast.error(tApiErr(t, error, fallbackKey));
    },
  });
  const title = isRename ? t('gallery.albumModal.renameTitle') : t('gallery.albumModal.moveTitle');
  const description = isRename
    ? t('gallery.albumModal.renameDescription', { name: album.name })
    : t('gallery.albumModal.moveDescription', { name: album.name });
  const submitDisabled = isRename
    ? !trimmedName || trimmedName === album.name
    : isLoadingAlbums || Boolean(albumsError) || selectedParentId === currentParentId;

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title} disableClickOutside={isPending}>
      <ModalTitle>{title}</ModalTitle>
      <SecondaryText>{description}</SecondaryText>

      {isRename ? (
        <Field>
          <Input
            label={t('common.labels.albumName')}
            value={name}
            onChangeText={setName}
            placeholder={t('common.labels.albumName')}
            error={trimmedName ? undefined : t('gallery.albumModal.nameRequired')}
            onSubmitEditing={() => {
              if (!submitDisabled) updateAlbum();
            }}
            autoFocus
          />
        </Field>
      ) : (
        <Field>
          <Text>{t('common.labels.parentAlbum')}</Text>
          {albumsError ? (
            <SecondaryText>{tApiErr(t, albumsError, 'gallery.albumModal.loadDestinationsFailure')}</SecondaryText>
          ) : (
            <GalleryAlbumTreePicker
              albums={albums}
              value={selectedParentId}
              onValueChange={setSelectedParentId}
              excludedAlbumIds={[album.id]}
              rootOption={{
                label: t('gallery.albumModal.moveRootLevel'),
                description: t('gallery.albumModal.moveRootLevelDescription'),
              }}
              loading={isLoadingAlbums}
              disabled={isPending}
              emptyLabel={t('gallery.albumModal.noAlbumsInGroup')}
              maxHeight={320}
              accessibilityContext={`${album.groupName} · ${server.label}`}
            />
          )}
        </Field>
      )}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={() => updateAlbum()} loading={isPending} disabled={submitDisabled}>
          {isRename ? t('gallery.albumModal.renameAlbum') : t('gallery.albumModal.moveAlbum')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

type GalleryAddToAlbumModalProps = {
  server: ServerConnectionWithClient;
  groupId: string;
  groupName: string;
  selectedPhotos: SelectedPhoto[];
  selectedAlbums?: SelectedAlbum[];
  onAdded?: (result: GallerySelectionActionResult) => void;
};

export const GalleryAddToAlbumModal = ({
  server,
  groupId,
  groupName,
  selectedPhotos,
  selectedAlbums = [],
  onAdded,
}: GalleryAddToAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const {
    data: albums = [],
    isPending: isLoadingAlbums,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server.id, groupId],
    queryFn: () => server.client.album.findAll({ groupId }),
  });

  const { mutate: addItems, isPending } = useMutation({
    mutationFn: async (albumId: string) => {
      const noOpAlbumIds = selectedAlbums
        .filter((album) => (album.parentAlbumId ?? null) === albumId)
        .map((album) => album.id);
      const noOpAlbumIdSet = new Set(noOpAlbumIds);
      const tasks: GallerySelectionTask[] = [];

      if (selectedPhotos.length) {
        tasks.push({
          photoIds: selectedPhotos.map((photo) => photo.id),
          run: () =>
            server.client.album.addPhotos(albumId, {
              photoIds: selectedPhotos.map((photo) => photo.id),
            }),
        });
      }

      for (const album of selectedAlbums) {
        if (!noOpAlbumIdSet.has(album.id)) {
          tasks.push({
            albumIds: [album.id],
            run: () => server.client.album.update(album.id, { parentId: albumId }),
          });
        }
      }

      return {
        albumId,
        result: await runGallerySelectionTasks(tasks, { completedAlbumIds: noOpAlbumIds }),
      };
    },
    onSuccess: ({ albumId, result }) => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      queryClient.invalidateQueries({ queryKey: ['albums', server.id, groupId] });
      queryClient.invalidateQueries({ queryKey: ['album-search'] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats'] });
      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      const destinationName =
        albums.find((album) => album.id === albumId)?.name ?? t('gallery.albumModal.destinationAlbum');

      if (completedCount) {
        toast.success(
          t('gallery.toasts.addToAlbumSuccess', {
            itemCount: completedCount,
            albumName: destinationName,
          })
        );
      }

      const failedCount = formatSelectionCount(t, result.failedPhotoIds.length, result.failedAlbumIds.length);
      if (failedCount) {
        toast.error(
          t('gallery.toasts.organizeSelectionFailure', {
            itemCount: failedCount,
            group: groupName,
            server: server.label,
            reason: formatSelectionErrors(t, result.errors),
          })
        );
      }

      onAdded?.(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'gallery.albumModal.addToAlbumFailure'));
    },
  });

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('gallery.albumModal.addToAlbumTitle')}
      disableClickOutside={isPending}
    >
      <ModalTitle>{t('gallery.albumModal.addToAlbumTitle')}</ModalTitle>
      <SecondaryText>
        {t('gallery.albumModal.selectedInGroupOnServer', {
          itemCount: selectionCount,
          group: groupName,
          server: server.label,
        })}
      </SecondaryText>

      {albumsError ? (
        <SecondaryText>{tApiErr(t, albumsError, 'gallery.albumModal.loadDestinationsFailure')}</SecondaryText>
      ) : (
        <GalleryAlbumTreePicker
          albums={albums}
          onValueChange={(albumId) => {
            if (albumId) addItems(albumId);
          }}
          disabledAlbumIds={selectedAlbums.map((album) => album.id)}
          loading={isLoadingAlbums}
          disabled={isPending}
          emptyLabel={t('gallery.albumModal.emptyState')}
          maxHeight={320}
          accessibilityContext={`${groupName} · ${server.label}`}
        />
      )}

      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.close')}
        </Button>
      </Actions>
    </Modal>
  );
};

type GalleryTrashSelectionModalProps = {
  server: ServerConnectionWithClient;
  groupId: string;
  groupName: string;
  selectedPhotos: SelectedPhoto[];
  selectedAlbums: SelectedAlbum[];
  onCompleted: (result: GallerySelectionActionResult) => void;
};

const groupAlbumsForDeletion = (
  selectedAlbums: SelectedAlbum[],
  albums: AlbumResponse[],
  childAction: AlbumChildDeletionAction
) => {
  if (childAction === 'move-to-parent') {
    return selectedAlbums.map((album) => ({ rootId: album.id, albumIds: [album.id] }));
  }

  const albumById = new Map(albums.map((album) => [album.id, album]));
  const selectedById = new Map(selectedAlbums.map((album) => [album.id, album]));
  const grouped = new Map<string, string[]>();

  for (const album of selectedAlbums) {
    const visited = new Set([album.id]);
    let rootId = album.id;
    let parentId = albumById.get(album.id)?.parentId ?? album.parentAlbumId ?? null;

    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      if (selectedById.has(parentId)) {
        rootId = parentId;
      }
      parentId = albumById.get(parentId)?.parentId ?? null;
    }

    grouped.set(rootId, [...(grouped.get(rootId) ?? []), album.id]);
  }

  return [...grouped].map(([rootId, albumIds]) => ({ rootId, albumIds: uniqueIds(albumIds) }));
};

export const GalleryTrashSelectionModal = ({
  server,
  groupId,
  groupName,
  selectedPhotos,
  selectedAlbums,
  onCompleted,
}: GalleryTrashSelectionModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const [childAction, setChildAction] = useState<AlbumChildDeletionAction | undefined>();
  const {
    data: albums = [],
    isPending: isLoadingAlbums,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server.id, groupId],
    queryFn: () => server.client.album.findAll({ groupId }),
  });

  const { mutate: trashSelection, isPending } = useMutation({
    mutationFn: async (selectedAction: AlbumChildDeletionAction) => {
      const tasks: GallerySelectionTask[] = [];

      if (selectedPhotos.length) {
        tasks.push({
          photoIds: selectedPhotos.map((photo) => photo.id),
          run: () =>
            server.client.photo.trashMany({
              photoIds: selectedPhotos.map((photo) => photo.id),
            }),
        });
      }

      for (const albumGroup of groupAlbumsForDeletion(selectedAlbums, albums, selectedAction)) {
        tasks.push({
          albumIds: albumGroup.albumIds,
          run: () =>
            server.client.album.remove(albumGroup.rootId, {
              childAction: selectedAction,
            }),
        });
      }

      return runGallerySelectionTasks(tasks);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      queryClient.invalidateQueries({ queryKey: ['albums'] });
      queryClient.invalidateQueries({ queryKey: ['album-search'] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats'] });

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      if (completedCount) {
        toast.success(t('gallery.toasts.trashSelectionSuccess', { itemCount: completedCount }));
      }

      const failedCount = formatSelectionCount(t, result.failedPhotoIds.length, result.failedAlbumIds.length);
      if (failedCount) {
        toast.error(
          t('gallery.toasts.trashSelectionFailure', {
            itemCount: failedCount,
            group: groupName,
            server: server.label,
            reason: formatSelectionErrors(t, result.errors),
          })
        );
      }

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'gallery.toasts.trashSelectionActionFailure'));
    },
  });

  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);
  const submitDisabled = !childAction || isPending || isLoadingAlbums || Boolean(albumsError);

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('gallery.albumModal.trashSelectionTitle')}
      disableClickOutside={isPending}
    >
      <ModalTitle>{t('gallery.albumModal.trashSelectionTitle')}</ModalTitle>
      <SecondaryText>
        {t('gallery.albumModal.trashSelectionDescription', {
          itemCount: selectionCount,
          group: groupName,
          server: server.label,
        })}
      </SecondaryText>
      {albumsError ? (
        <SecondaryText>{tApiErr(t, albumsError, 'gallery.albumModal.loadDestinationsFailure')}</SecondaryText>
      ) : (
        <Field>
          <Select
            label={t('gallery.albumModal.subalbumAction')}
            placeholder={t('gallery.albumModal.selectSubalbumAction')}
            closeLabel={t('common.actions.close')}
            value={childAction}
            disabled={isPending}
            options={[
              {
                label: t('gallery.albumModal.moveSubalbums'),
                value: 'move-to-parent',
              },
              {
                label: t('gallery.albumModal.deleteSubalbums'),
                value: 'delete-recursively',
              },
            ]}
            onValueChange={(value) => setChildAction(value as AlbumChildDeletionAction)}
          />
          <SecondaryText>{t('gallery.albumModal.photoDeleteSafety')}</SecondaryText>
        </Field>
      )}
      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={() => {
            if (childAction) trashSelection(childAction);
          }}
          loading={isPending}
          disabled={submitDisabled}
        >
          {t('gallery.actions.trash')}
        </Button>
      </Actions>
    </Modal>
  );
};

type GalleryConfirmationModalProps = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
};

export const GalleryConfirmationModal = ({
  title,
  message,
  confirmLabel,
  destructive = false,
  onConfirm,
}: GalleryConfirmationModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const [isPending, setIsPending] = useState(false);

  const handleConfirm = async () => {
    setIsPending(true);
    try {
      await onConfirm();
    } finally {
      setIsPending(false);
    }
    closeModal();
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title} disableClickOutside={isPending}>
      <ModalTitle>{title}</ModalTitle>
      <SecondaryText>{message}</SecondaryText>
      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          variant={destructive ? 'destructive' : 'primary'}
          onPress={() => void handleConfirm()}
          loading={isPending}
        >
          {confirmLabel}
        </Button>
      </Actions>
    </Modal>
  );
};

type GalleryDeleteAlbumModalProps = {
  server: ServerConnectionWithClient;
  album: {
    id: string;
    name: string;
  };
  onDeleted?: () => void;
};

export const GalleryDeleteAlbumModal = ({ server, album, onDeleted }: GalleryDeleteAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const [childAction, setChildAction] = useState<AlbumChildDeletionAction | undefined>();
  const { mutate: remove, isPending } = useMutation({
    mutationFn: (selectedAction: AlbumChildDeletionAction) =>
      server.client.album.remove(album.id, {
        childAction: selectedAction,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      queryClient.invalidateQueries({ queryKey: ['albums'] });
      toast.success(t('gallery.toasts.deleteAlbumSuccess', { name: album.name }));
      onDeleted?.();
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'gallery.toasts.deleteAlbumFailure'));
    },
  });

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('gallery.albumModal.deleteTitle')}
      disableClickOutside={isPending}
    >
      <ModalTitle>{t('gallery.albumModal.deleteTitle')}</ModalTitle>
      <SecondaryText>{t('gallery.albumModal.deleteDescription', { name: album.name })}</SecondaryText>
      <Field>
        <Select
          label={t('gallery.albumModal.subalbumAction')}
          placeholder={t('gallery.albumModal.selectSubalbumAction')}
          closeLabel={t('common.actions.close')}
          value={childAction}
          options={[
            {
              label: t('gallery.albumModal.moveSubalbums'),
              value: 'move-to-parent',
            },
            {
              label: t('gallery.albumModal.deleteSubalbums'),
              value: 'delete-recursively',
            },
          ]}
          onValueChange={(value) => setChildAction(value as AlbumChildDeletionAction)}
        />
        <SecondaryText>{t('gallery.albumModal.photoDeleteSafety')}</SecondaryText>
      </Field>
      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={() => {
            if (childAction) remove(childAction);
          }}
          loading={isPending}
          disabled={!childAction}
        >
          {t('gallery.albumModal.deleteAlbum')}
        </Button>
      </Actions>
    </Modal>
  );
};
