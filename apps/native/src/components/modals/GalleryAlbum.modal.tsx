import { toast } from '@repo/shared/native/toast';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AlbumChildDeletionAction, type AlbumResponse } from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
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

type AlbumPathItem = {
  id: string;
  name: string;
};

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
  onCreated?: () => void;
};

export const GalleryCreateAlbumModal = ({
  servers,
  groups,
  parentAlbum = null,
  selectedPhotos = [],
  onCreated,
}: GalleryCreateAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const serverIds = new Set(servers.map((server) => server.id));
  const selectedPhotoGroupKeys = new Set(selectedPhotos.map((photo) => `${photo.serverId}:${photo.groupId}`));
  const selectableGroups = [...groups]
    .filter(
      (group) =>
        serverIds.has(group.serverId) &&
        canEditGroup(group) &&
        (!parentAlbum || (group.serverId === parentAlbum.serverId && group.id === parentAlbum.groupId)) &&
        (!selectedPhotos.length ||
          (selectedPhotoGroupKeys.size === 1 && selectedPhotoGroupKeys.has(`${group.serverId}:${group.id}`)))
    )
    .sort((left, right) => {
      const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
      return personalDifference || left.name.localeCompare(right.name);
    });
  const initialGroup =
    selectableGroups.find(
      (group) =>
        (parentAlbum && group.serverId === parentAlbum.serverId && group.id === parentAlbum.groupId) ||
        (selectedPhotos.length > 0 &&
          group.serverId === selectedPhotos[0]?.serverId &&
          group.id === selectedPhotos[0]?.groupId)
    ) ?? selectableGroups[0];
  const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;
  const [selectedGroupKey, setSelectedGroupKey] = useState(initialGroup ? getGroupKey(initialGroup) : '');
  const [selectedParentId, setSelectedParentId] = useState<string | null>(parentAlbum?.id ?? null);
  const selectedPhotoCount = selectedPhotos.length;
  const formatCount = (count: number, label: 'album' | 'photo') => {
    const nounKey = label === 'album' ? 'albums' : 'photos';
    return `${count} ${t(`common.nouns.${nounKey}`)}`;
  };
  const createAlbumCopy =
    selectedPhotoCount > 0
      ? {
          title: t('gallery.albumModal.createFromSelectionTitle'),
          description: t('gallery.albumModal.createFromSelectionDescription', {
            photoCount: formatCount(selectedPhotoCount, 'photo'),
          }),
          success: t('gallery.albumModal.createAlbumWithPhotosSuccess', {
            photoCount: formatCount(selectedPhotoCount, 'photo'),
          }),
        }
      : parentAlbum
        ? {
            title: t('gallery.albumModal.createSubalbumTitle'),
            description: t('gallery.albumModal.createSubalbumDescription', { name: parentAlbum.name }),
            success: t('gallery.albumModal.subalbumCreated'),
          }
        : {
            title: t('gallery.albumModal.createTitle'),
            description: t('gallery.albumModal.createDescription'),
            success: t('gallery.albumModal.createAlbumSuccess'),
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

  const { data: albums = [], isPending: isAlbumsPending } = useQuery({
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
  const selectedParentExists =
    selectedParentId === null ||
    albums.some((album) => album.id === selectedParentId && album.groupId === selectedGroup?.id) ||
    (isLoadingAlbums && selectedParentIsCurrentContext && parentAlbum?.id === selectedParentId);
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

    const stillExists = albums.some((album) => album.id === selectedParentId && album.groupId === selectedGroup.id);
    if (!stillExists) {
      setSelectedParentId(null);
    }
  }, [albums, isLoadingAlbums, selectedGroup, selectedParentId]);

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

      return selectedServer.client.album.create({
        name: trimmedName,
        groupId: selectedGroup.id,
        parentId: validSelectedParentId,
        photoIds: selectedPhotos.map((photo) => photo.id),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      if (selectedServer) {
        queryClient.invalidateQueries({ queryKey: ['albums', selectedServer.id, selectedGroup?.id] });
      }
      onCreated?.();
      toast.success(createAlbumCopy.success);
      closeModal();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t('gallery.toasts.createAlbumFailure'));
    },
  });

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={createAlbumCopy.title}>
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
            disabled={Boolean(parentAlbum) || selectedPhotoGroupKeys.size === 1}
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
        <GalleryAlbumTreePicker
          albums={albums}
          value={validSelectedParentId}
          onValueChange={setSelectedParentId}
          rootOption={{
            label: selectedPhotoCount > 0 ? t('gallery.albumModal.topLevelAlbum') : t('gallery.albumModal.noParent'),
            description: t('gallery.albumModal.rootLevelDescription'),
          }}
          loading={isLoadingAlbums}
          disabled={isPending || !selectedGroup}
          emptyLabel={t('gallery.albumModal.noAlbumsInGroup')}
          maxHeight={256}
          accessibilityContext={albumContext}
        />
      </Field>

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={() => createAlbum()} loading={isPending} disabled={!selectedGroup}>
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

export const GalleryManageAlbumModal = ({
  mode,
  server,
  album,
  onRenamed,
  onMoved,
}: GalleryManageAlbumModalProps) => {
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
      const fallback = isRename
        ? t('gallery.toasts.renameAlbumFailure')
        : t('gallery.toasts.moveAlbumFailure');
      toast.error(error instanceof Error ? error.message : fallback);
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
            <SecondaryText>
              {albumsError instanceof Error ? albumsError.message : t('gallery.albumModal.loadDestinationsFailure')}
            </SecondaryText>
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
  onAdded?: () => void;
};

export const GalleryAddToAlbumModal = ({
  server,
  groupId,
  groupName,
  selectedPhotos,
  onAdded,
}: GalleryAddToAlbumModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const formatCount = (count: number, label: 'album' | 'photo') => {
    const nounKey = label === 'album' ? 'albums' : 'photos';
    return `${count} ${t(`common.nouns.${nounKey}`)}`;
  };
  const { data: albums = [], isPending: isLoadingAlbums } = useQuery({
    queryKey: ['albums', server.id, groupId],
    queryFn: () => server.client.album.findAll({ groupId }),
  });

  const { mutate: addPhotos, isPending } = useMutation({
    mutationFn: (albumId: string) =>
      server.client.album.addPhotos(albumId, {
        photoIds: selectedPhotos.map((photo) => photo.id),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
      queryClient.invalidateQueries({ queryKey: ['albums', server.id, groupId] });
      onAdded?.();
      toast.success(t('gallery.toasts.addToAlbumSuccess'));
      closeModal();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t('gallery.albumModal.addToAlbumFailure'));
    },
  });

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('gallery.albumModal.addToAlbumTitle')}>
      <ModalTitle>{t('gallery.albumModal.addToAlbumTitle')}</ModalTitle>
      <SecondaryText>
        {t('gallery.albumModal.selectedInGroupOnServer', {
          photoCount: formatCount(selectedPhotos.length, 'photo'),
          group: groupName,
          server: server.label,
        })}
      </SecondaryText>

      <GalleryAlbumTreePicker
        albums={albums}
        onValueChange={(albumId) => {
          if (albumId) addPhotos(albumId);
        }}
        loading={isLoadingAlbums}
        disabled={isPending}
        emptyLabel={t('gallery.albumModal.emptyState')}
        maxHeight={320}
        accessibilityContext={`${groupName} · ${server.label}`}
      />

      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.close')}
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
      toast.error(error instanceof Error ? error.message : t('gallery.toasts.deleteAlbumFailure'));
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
