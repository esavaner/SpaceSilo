import { CompactStack, SecondaryText } from '../layout';
import { formatSelectionCount, invalidateGalleryQueries } from '@/utils/gallery-actions';
import { toast } from '@repo/shared/native/toast';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields } from '../GroupDestinationFields';
import { ServerErrors } from '../ServerErrors';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { uniqueIds, type AlbumChildDeletionAction, type AlbumResponse } from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type TFunction } from 'i18next';
import styled from 'styled-components/native';
import {
  GalleryAlbumTreePicker,
  getAlbumAndDescendantIds,
  groupAlbumsByParent,
} from '@/components/gallery/GalleryAlbumTreePicker';
import { tApiErr } from '@/i18n/translate';
import { Button, Input, InputInfo, Modal, ModalButtons, ModalTitle, Select, useModal } from '@repo/shared/native';

const Actions = styled(ModalButtons)`
  justify-content: flex-end;
`;

type GalleryItem = {
  id: string;
  serverId: string;
  groupId: string;
};

type AlbumParentContext = GalleryItem & { name: string };

type SelectedAlbum = AlbumParentContext & {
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

type AlbumPathItem = Pick<AlbumResponse, 'id' | 'name'>;

function useGroupAlbums(server: ServerConnectionWithClient | null, groupId?: string, enabled = true) {
  const canLoad = enabled && !!server && groupId !== undefined;
  const {
    data: albums = [],
    isPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server?.id, groupId],
    queryFn: () => server!.client.album.findAll({ groupId }),
    enabled: canLoad,
  });
  return { albums, albumsError, isLoadingAlbums: canLoad && isPending };
}

const SubalbumActionField = ({
  value,
  submitted,
  disabled,
  onChange,
}: {
  value: AlbumChildDeletionAction | undefined;
  submitted: boolean;
  disabled?: boolean;
  onChange: (value: AlbumChildDeletionAction) => void;
}) => {
  const { t } = useTranslation();
  return (
    <CompactStack>
      <Select
        label={t('albums.subalbums')}
        placeholder={t('albums.chooseAction')}
        error={submitted && !value ? t('albums.chooseAction') : undefined}
        closeLabel={t('close')}
        value={value}
        disabled={disabled}
        options={[
          { label: t('albums.moveSubs'), value: 'move-to-parent' },
          { label: t('albums.deleteSubs'), value: 'delete-recursively' },
        ]}
        onValueChange={(next) => onChange(next as AlbumChildDeletionAction)}
      />
      <SecondaryText>{t('albums.photoSafety')}</SecondaryText>
    </CompactStack>
  );
};

const runGallerySelectionTasks = async (
  tasks: GallerySelectionTask[],
  completed: Partial<Pick<GallerySelectionActionResult, 'completedPhotoIds' | 'completedAlbumIds'>> = {}
): Promise<GallerySelectionActionResult> => {
  const completedPhotoIds = new Set(completed.completedPhotoIds);
  const completedAlbumIds = new Set(completed.completedAlbumIds);
  const failedPhotoIds = new Set<string>();
  const failedAlbumIds = new Set<string>();
  const errors: unknown[] = [];
  const settled = await Promise.allSettled(tasks.map(async (task) => task.run()));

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

const reportSelectionFailure = (
  t: TFunction,
  result: GallerySelectionActionResult,
  key: string,
  group: string,
  server: string
) => {
  const itemCount = formatSelectionCount(t, result.failedPhotoIds.length, result.failedAlbumIds.length);
  if (!itemCount) return;
  const reason = [...new Set(result.errors.map((error) => tApiErr(t, error)))].join('; ');
  toast.error(t(key, { itemCount, group, server, reason }));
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
  groups: GroupListItem[];
  parentAlbum?: AlbumParentContext | null;
  selectedPhotos?: GalleryItem[];
  selectedAlbums?: SelectedAlbum[];
  onCreated?: (result: GallerySelectionActionResult) => void;
};

export const GalleryCreateAlbumModal = ({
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
      const result = await runGallerySelectionTasks(
        selectedAlbums.map((album) => ({
          albumIds: [album.id],
          run: () => server.client.album.update(album.id, { parentId: createdAlbum.id }),
        })),
        { completedPhotoIds: photoIds }
      );

      return { album: createdAlbum, result };
    },
    onSuccess: ({ album, result }) => {
      invalidateGalleryQueries(
        queryClient,
        selectedServer ? ['albums', selectedServer.id, selectedGroup?.id] : ['albums']
      );

      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      toast.success(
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

      onCreated?.(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'albums.createFailed'));
    },
  });

  const submit = () => {
    setSubmitted(true);
    if (!selectedServer || !selectedGroup || !name.trim() || isLoadingAlbums || albumsError || isPending) return;
    createAlbum({ server: selectedServer, groupId: selectedGroup.id });
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={createAlbumCopy.title} disableClickOutside={isPending}>
      <ModalTitle>{createAlbumCopy.title}</ModalTitle>
      <SecondaryText>{createAlbumCopy.description}</SecondaryText>

      <CompactStack>
        <ServerErrors errors={destination.groupErrors} />
        {source ? (
          <SecondaryText>{albumContext}</SecondaryText>
        ) : (
          <GroupDestinationFields destination={destination} groupPlaceholder={t('groups.select')} />
        )}
        {(!selectedGroup || !selectedServer) &&
          (submitted && !destination.isGroupsLoading ? (
            <InputInfo error>{t('albums.noGroups')}</InputInfo>
          ) : (
            <SecondaryText>{t(destination.isGroupsLoading ? 'loading' : 'albums.noGroups')}</SecondaryText>
          ))}
      </CompactStack>

      <CompactStack>
        <Input
          label={t('albums.name')}
          value={name}
          onChangeText={setName}
          placeholder={parentAlbum ? t('albums.subName') : t('albums.name')}
          error={submitted && !name.trim() ? t('albums.nameRequired') : undefined}
          onSubmitEditing={submit}
          autoFocus
        />
      </CompactStack>

      <CompactStack>
        {albumsError ? (
          <SecondaryText>{tApiErr(t, albumsError, 'albums.loadFailed')}</SecondaryText>
        ) : (
          <GalleryAlbumTreePicker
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
            disabled={isPending || !selectedGroup}
            emptyLabel={t('albums.none')}
            maxHeight={256}
            accessibilityContext={albumContext}
          />
        )}
      </CompactStack>

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} loading={isPending}>
          {parentAlbum ? t('albums.createSub') : t('albums.create')}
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
      return { updated, parentPath: isRename ? [] : buildAlbumPath(albums, updated.parentId ?? null) };
    },
    onSuccess: ({ updated, parentPath }) => {
      if (isRename) onRenamed?.(updated);
      else onMoved?.(updated, parentPath);
      toast.success(t(isRename ? 'albums.renamed' : 'albums.moved', { name: updated.name }));
      closeModal();
    },
    onError: (error) => {
      const fallbackKey = isRename ? 'albums.renameFailed' : 'albums.moveFailed';
      toast.error(tApiErr(t, error, fallbackKey));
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
    <Modal closeLabel={t('close')} accessibilityLabel={title} disableClickOutside={isPending}>
      <ModalTitle>{title}</ModalTitle>
      <SecondaryText>{description}</SecondaryText>

      {isRename ? (
        <CompactStack>
          <Input
            label={t('albums.name')}
            value={name}
            onChangeText={setName}
            placeholder={t('albums.name')}
            error={submitted ? nameError : undefined}
            onSubmitEditing={submit}
            autoFocus
          />
        </CompactStack>
      ) : (
        <CompactStack>
          {albumsError ? (
            <SecondaryText>{tApiErr(t, albumsError, 'albums.loadFailed')}</SecondaryText>
          ) : (
            <GalleryAlbumTreePicker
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
              emptyLabel={t('albums.none')}
              maxHeight={320}
              accessibilityContext={`${album.groupName} · ${server.label}`}
            />
          )}
          {submitted && parentError && !albumsError && <InputInfo error>{parentError}</InputInfo>}
        </CompactStack>
      )}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} loading={isPending}>
          {title}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

type GalleryAddToAlbumModalProps = {
  server: ServerConnectionWithClient;
  groupId: string;
  groupName: string;
  selectedPhotos: GalleryItem[];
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
  const { albums, albumsError, isLoadingAlbums } = useGroupAlbums(server, groupId);

  const { mutate: addItems, isPending } = useMutation({
    mutationFn: async (albumId: string) => {
      const noOpAlbumIds: string[] = [];
      const tasks: GallerySelectionTask[] = [];
      const photoIds = selectedPhotos.map((photo) => photo.id);
      if (photoIds.length) {
        tasks.push({ photoIds, run: () => server.client.album.addPhotos(albumId, { photoIds }) });
      }

      for (const album of selectedAlbums) {
        if ((album.parentAlbumId ?? null) === albumId) {
          noOpAlbumIds.push(album.id);
        } else {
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
      invalidateGalleryQueries(queryClient, ['albums', server.id, groupId]);
      const completedCount = formatSelectionCount(t, result.completedPhotoIds.length, result.completedAlbumIds.length);
      const destinationName = albums.find((album) => album.id === albumId)?.name ?? t('albums.destination');

      if (completedCount) {
        toast.success(
          t('albums.added', {
            itemCount: completedCount,
            albumName: destinationName,
          })
        );
      }

      reportSelectionFailure(t, result, 'gallery.organizeFailed', groupName, server.label);

      onAdded?.(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'albums.addFailed'));
    },
  });

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('albums.add')} disableClickOutside={isPending}>
      <ModalTitle>{t('albums.add')}</ModalTitle>
      <SecondaryText>
        {t('albums.selected', {
          itemCount: selectionCount,
          group: groupName,
          server: server.label,
        })}
      </SecondaryText>

      {albumsError ? (
        <SecondaryText>{tApiErr(t, albumsError, 'albums.loadFailed')}</SecondaryText>
      ) : (
        <GalleryAlbumTreePicker
          albums={albums}
          onValueChange={(albumId) => {
            if (albumId) addItems(albumId);
          }}
          disabledAlbumIds={selectedAlbums.map((album) => album.id)}
          loading={isLoadingAlbums}
          disabled={isPending}
          emptyLabel={t('albums.noDestinations')}
          maxHeight={320}
          accessibilityContext={`${groupName} · ${server.label}`}
        />
      )}

      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('close')}
        </Button>
      </Actions>
    </Modal>
  );
};

type GalleryTrashSelectionModalProps = {
  server: ServerConnectionWithClient;
  groupId: string;
  groupName: string;
  selectedPhotos: GalleryItem[];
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
  const [submitted, setSubmitted] = useState(false);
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
        toast.success(t('gallery.selectionTrashed', { itemCount: completedCount }));
      }

      reportSelectionFailure(t, result, 'gallery.trashGroupFailed', groupName, server.label);

      onCompleted(result);
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'gallery.selectionFailed'));
    },
  });

  const selectionCount = formatSelectionCount(t, selectedPhotos.length, selectedAlbums.length);

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('albums.trashSelection')} disableClickOutside={isPending}>
      <ModalTitle>{t('albums.trashSelection')}</ModalTitle>
      <SecondaryText>
        {t('albums.trashHelp', {
          itemCount: selectionCount,
          group: groupName,
          server: server.label,
        })}
      </SecondaryText>
      {albumsError ? (
        <SecondaryText>{tApiErr(t, albumsError, 'albums.loadFailed')}</SecondaryText>
      ) : (
        <SubalbumActionField value={childAction} submitted={submitted} disabled={isPending} onChange={setChildAction} />
      )}
      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={() => {
            setSubmitted(true);
            if (childAction && !isLoadingAlbums && !albumsError) trashSelection(childAction);
          }}
          loading={isPending}
          disabled={isLoadingAlbums || Boolean(albumsError)}
        >
          {t('trash')}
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
  const [submitted, setSubmitted] = useState(false);
  const { mutate: remove, isPending } = useMutation({
    mutationFn: (selectedAction: AlbumChildDeletionAction) =>
      server.client.album.remove(album.id, {
        childAction: selectedAction,
      }),
    onSuccess: () => {
      invalidateGalleryQueries(queryClient, ['albums'], false);
      toast.success(t('albums.trashed', { name: album.name }));
      onDeleted?.();
      closeModal();
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'albums.deleteFailed'));
    },
  });

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('albums.delete')} disableClickOutside={isPending}>
      <ModalTitle>{t('albums.delete')}</ModalTitle>
      <SecondaryText>{t('albums.deleteHelp', { name: album.name })}</SecondaryText>
      <SubalbumActionField value={childAction} submitted={submitted} disabled={isPending} onChange={setChildAction} />
      <Actions>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={() => {
            setSubmitted(true);
            if (childAction) remove(childAction);
          }}
          loading={isPending}
        >
          {t('albums.trash')}
        </Button>
      </Actions>
    </Modal>
  );
};
