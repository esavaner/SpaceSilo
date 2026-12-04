import { BaseLayout } from '@/components/base-layout';
import { GalleryBrowserHeader } from '@/components/gallery/GalleryBrowserHeader';
import {
  GalleryGrid,
  type GalleryAlbumItem,
  type GalleryGroup,
  type GalleryItem,
  type GalleryPhotoItem,
  type GalleryScrollMetrics,
} from '@/components/gallery/GalleryBrowserGrid';
import {
  GalleryAddToAlbumModal,
  GalleryCreateAlbumModal,
  GalleryDeleteAlbumModal,
  GalleryManageAlbumModal,
} from '@/components/modals/GalleryAlbum.modal';
import { GalleryUploadModal } from '@/components/modals/GalleryUpload.modal';
import { toast } from '@repo/shared/native/toast';
import { resolveAppLanguage } from '@/i18n';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { useAlbumSearch, type AlbumSearchItem } from '@/hooks/useAlbumSearch';
import { useGalleryFeed } from '@/hooks/useGalleryFeed';
import { canAdminGroup, canEditGroup, useGroupList, type GroupListItem } from '@/hooks/useGroupList';
import { useServerQueries } from '@/hooks/useServerQueries';
import { ServerErrors } from '@/components/ServerErrors';
import { type AlbumResponse, type GalleryImageResponse, type GalleryViewMode } from '@repo/shared/common';
import { Button, Icon, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { endOfWeek, format, startOfWeek } from 'date-fns';
import { enUS, pl } from 'date-fns/locale';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import styled from 'styled-components/native';
import { GalleryLightbox } from './GalleryLightbox';

const AlbumSearchResult = styled.Pressable`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.stronger};
  }
`;

const AlbumSearchDetails = styled.View`
  flex: 1;
  gap: ${theme.spacing[50]};
`;

const TrashAlbumList = styled.View`
  gap: ${theme.spacing[200]};
`;

const TrashAlbumCard = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.medium};
`;

const TrashAlbumDetails = styled.View`
  flex: 1;
  min-width: 180px;
  gap: ${theme.spacing[50]};
`;

export type GalleryBrowserMode = 'gallery' | 'trash';

type GroupBy = 'day' | 'week' | 'month' | 'year' | 'none';

type GalleryGroupMeta = Omit<GalleryGroup, 'items'>;

type AlbumPathEntry = {
  id: string;
  name: string;
  serverId: string;
  label: string;
  groupId: string;
};

type TrashedAlbum = AlbumResponse & {
  serverId: string;
};

type GalleryLightboxItem = {
  key: string;
  uri: string;
  headers?: Record<string, string>;
  serverId: string;
  mediaId: string;
};

type SelectedPhotoAction = 'trash' | 'restore' | 'delete-permanently' | 'remove-from-album';

type AllTrashAction = 'restore-all' | 'delete-all';

type PendingAction = SelectedPhotoAction | AllTrashAction | null;

type LabelledOption<T extends string> = {
  label: string;
  value: T;
};

const LOAD_MORE_THRESHOLD_PX = 720;

const getGalleryGroupFilterKey = (serverId: string, groupId: string) => `${serverId}:${groupId}`;

const hydrateGalleryItem = (
  item: GalleryImageResponse,
  server: ServerConnectionWithClient,
  headers: Record<string, string>
): GalleryItem[] => {
  const base = { ...item, serverId: server.id, baseUrl: server.baseUrl, label: server.label, headers };

  if (item.type === 'album') {
    return item.name ? [{ ...base, type: 'album', name: item.name }] : [];
  }

  return item.imagePath && item.previewPath && item.thumbnailPath
    ? [
        {
          ...base,
          type: 'photo',
          imagePath: item.imagePath,
          previewPath: item.previewPath,
          thumbnailPath: item.thumbnailPath,
        },
      ]
    : [];
};

const groupGalleryItems = (
  items: GalleryItem[],
  groupBy: GroupBy,
  formatters: Record<Exclude<GroupBy, 'none'>, (date: Date) => GalleryGroupMeta>
): GalleryGroup[] => {
  if (groupBy === 'none') {
    return [{ key: 'all', label: '', items }];
  }

  const groups = new Map<string, GalleryGroup>();

  for (const item of items) {
    const { key, label } = formatters[groupBy](new Date(item.capturedAt ?? item.createdAt));
    const group = groups.get(key);

    if (group) {
      group.items.push(item);
    } else {
      groups.set(key, { key, label, items: [item] });
    }
  }

  return [...groups.values()];
};

export function GalleryBrowser({ mode = 'gallery' }: { mode?: GalleryBrowserMode }) {
  const isTrashMode = mode === 'trash';
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { servers } = useServerContext();
  const { openModal } = useModal();
  const { clearSearch, query: albumSearchQuery, results: albumSearchResults, searchAlbums } = useAlbumSearch();
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef<GroupListItem | null>(null);
  const galleryScrollViewRef = useRef<ScrollView>(null);
  const galleryScrollMetricsRef = useRef<GalleryScrollMetrics>({
    contentHeight: 0,
    offsetY: 0,
    viewportHeight: 0,
  });
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const [viewMode, setViewMode] = useState<GalleryViewMode>('photos-only');
  const [albumPath, setAlbumPath] = useState<AlbumPathEntry[]>([]);
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState<number | null>(null);
  const [selectedItemMap, setSelectedItemMap] = useState<Record<string, GalleryItem>>({});
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const {
    groups,
    groupErrors,
    includedGroups,
    isGroupIncluded,
    handleToggleIncludedGroup: toggleGroup,
  } = useGroupList();

  const currentAlbum = isTrashMode || albumPath.length === 0 ? null : albumPath[albumPath.length - 1];
  const appLanguage = resolveAppLanguage(i18n.language);
  const dateLocale = appLanguage === 'pl' ? pl : enUS;
  const formatPhotoCount = (count: number) => `${count} ${t('common.nouns.photos')}`;
  const formatItemCount = (count: number) => t('common.counts.item', { count });
  const formatServerCount = (count: number) => `${count} ${t('common.nouns.servers')}`;
  const mixedSelectionReason = t('gallery.mixedSelectionReason');
  const groupByOptions: LabelledOption<GroupBy>[] = [
    { label: t('gallery.groupBy.day'), value: 'day' },
    { label: t('gallery.groupBy.week'), value: 'week' },
    { label: t('gallery.groupBy.month'), value: 'month' },
    { label: t('gallery.groupBy.year'), value: 'year' },
    { label: t('gallery.groupBy.none'), value: 'none' },
  ];
  const galleryViewModeOptions: LabelledOption<GalleryViewMode>[] = [
    { label: t('gallery.viewModes.photosOnly'), value: 'photos-only' },
    { label: t('gallery.viewModes.photosAndAlbums'), value: 'photos-and-albums' },
    { label: t('gallery.viewModes.albumsOnly'), value: 'albums-only' },
    { label: t('gallery.viewModes.photosNotInAlbumsOnly'), value: 'photos-not-in-albums-only' },
  ];
  const groupFormatters: Record<Exclude<GroupBy, 'none'>, (date: Date) => GalleryGroupMeta> = {
    day: (date) => ({
      key: format(date, 'yyyy-MM-dd'),
      label: format(date, 'EEEE, d MMMM yyyy', { locale: dateLocale }),
    }),
    week: (date) => {
      const start = startOfWeek(date, { weekStartsOn: 1 });
      const end = endOfWeek(date, { weekStartsOn: 1 });

      return {
        key: format(start, "yyyy-'W'II"),
        label: `${format(start, 'd MMM', { locale: dateLocale })} - ${format(end, 'd MMM yyyy', { locale: dateLocale })}`,
      };
    },
    month: (date) => ({
      key: format(date, 'yyyy-MM'),
      label: format(date, 'MMMM yyyy', { locale: dateLocale }),
    }),
    year: (date) => ({
      key: format(date, 'yyyy'),
      label: format(date, 'yyyy', { locale: dateLocale }),
    }),
  };
  const selectedActions: Record<
    SelectedPhotoAction,
    {
      run: (server: ServerConnectionWithClient, photoIds: string[]) => Promise<{ count: number }>;
      success: (count: number) => string;
      failure: (count: number) => string;
      confirm?: (count: number) => { title: string; message: string };
    }
  > = {
    trash: {
      run: (server, photoIds) => server.client.photo.trashMany({ photoIds }),
      success: (count) => t('gallery.toasts.trashSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.trashFailure', { serverCount: formatServerCount(count) }),
    },
    restore: {
      run: (server, photoIds) => server.client.photo.restoreMany({ photoIds }),
      success: (count) => t('gallery.toasts.restoreSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.restoreFailure', { serverCount: formatServerCount(count) }),
    },
    'remove-from-album': {
      run: async (server, photoIds) => {
        if (!currentAlbum) {
          throw new Error(t('gallery.errors.noActiveServers'));
        }
        await server.client.album.removePhotos(currentAlbum.id, { photoIds });
        return { count: photoIds.length };
      },
      success: (count) => t('gallery.toasts.removeFromAlbumSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.removeFromAlbumFailure', { serverCount: formatServerCount(count) }),
      confirm: (count) => ({
        title: t('gallery.confirmations.removeFromAlbumTitle'),
        message: t('gallery.confirmations.removeFromAlbumMessage', {
          photoCount: formatPhotoCount(count),
          albumName: currentAlbum?.name ?? '',
        }),
      }),
    },
    'delete-permanently': {
      run: (server, photoIds) => server.client.photo.removeManyPermanently({ photoIds }),
      success: (count) => t('gallery.toasts.deleteSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.deleteFailure', { serverCount: formatServerCount(count) }),
      confirm: (count) => ({
        title: t('gallery.confirmations.deletePermanentTitle'),
        message: t('gallery.confirmations.deletePermanentMessage', { photoCount: formatPhotoCount(count) }),
      }),
    },
  };
  const allTrashActions: Record<
    AllTrashAction,
    {
      run: (server: ServerConnectionWithClient, groupIds: string[]) => Promise<{ count: number }>;
      success: (count: number) => string;
      failure: (count: number) => string;
      empty: string;
      confirm?: { title: string; message: string };
    }
  > = {
    'restore-all': {
      run: (server, groupIds) => server.client.photo.restoreAll({ groupIds }),
      success: (count) => t('gallery.toasts.allRestoreSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.allRestoreFailure', { serverCount: formatServerCount(count) }),
      empty: t('gallery.toasts.allRestoreEmpty'),
    },
    'delete-all': {
      run: (server, groupIds) => server.client.photo.removeAllTrashed({ groupIds }),
      success: (count) => t('gallery.toasts.allDeleteSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.allDeleteFailure', { serverCount: formatServerCount(count) }),
      empty: t('gallery.toasts.allDeleteEmpty'),
      confirm: {
        title: t('gallery.confirmations.deleteAllTitle'),
        message: t('gallery.confirmations.deleteAllMessage'),
      },
    },
  };
  const effectiveGroupBy = isTrashMode ? 'day' : groupBy;
  const effectiveViewMode = isTrashMode ? 'photos-only' : viewMode;
  const scopedServers = currentAlbum ? servers.filter((server) => server.id === currentAlbum.serverId) : servers;
  const columnCount = width > 1280 ? 5 : width > 1024 ? 4 : width > 768 ? 3 : 2;
  const serversById = new Map(servers.map((server) => [server.id, server]));
  const groupFilterOptions = groups.map((group) => ({
    key: getGalleryGroupFilterKey(group.serverId, group.id),
    label: group.name,
    serverId: group.serverId,
    serverLabel: serversById.get(group.serverId)?.label ?? t('common.messages.connectedServer'),
  }));
  const excludedGroupIdsByServer = new Map<string, string[]>();

  for (const group of groups) {
    if (!isGroupIncluded(group)) {
      excludedGroupIdsByServer.set(group.serverId, [...(excludedGroupIdsByServer.get(group.serverId) ?? []), group.id]);
    }
  }

  const excludedGroupFilterKey = JSON.stringify([...excludedGroupIdsByServer.entries()]);
  const includedGroupKeys = includedGroups.map((group) => getGalleryGroupFilterKey(group.serverId, group.id));
  const includedGroupKeySet = new Set(includedGroupKeys);
  const {
    data: trashedAlbums,
    isLoading: isLoadingTrashedAlbums,
    errors: trashedAlbumErrors,
  } = useServerQueries({
    resource: 'albums',
    servers,
    params: () => ['trash'],
    queryFn: (server) => server.client.album.findAll({ trash: true }),
    enabled: isTrashMode,
  });
  const visibleTrashedAlbums = trashedAlbums.filter((album) =>
    includedGroupKeySet.has(getGalleryGroupFilterKey(album.serverId, album.groupId))
  );

  useEffect(() => {
    if (isTrashMode) {
      setAlbumPath([]);
      setGroupBy('day');
      setViewMode('photos-only');
    }
  }, [isTrashMode]);

  useEffect(() => {
    if (currentAlbum && scopedServers.length === 0) {
      setAlbumPath([]);
    }
  }, [currentAlbum, scopedServers.length]);

  useEffect(() => {
    setSelectedItemMap({});
    setSelectedPhotoIndex(null);
  }, [currentAlbum?.id, effectiveViewMode, isTrashMode, excludedGroupFilterKey]);

  const {
    items: feedItems,
    errors: feedErrors,
    hasMore: hasMorePhotos,
    isPending,
    isLoadingMore,
    loadMore,
  } = useGalleryFeed({
    servers: scopedServers,
    getRequest: (server) => ({
      viewMode: effectiveViewMode,
      parentAlbumId: isTrashMode ? undefined : currentAlbum?.id,
      trash: isTrashMode ? true : undefined,
      excludedGroupIds: excludedGroupIdsByServer.get(server.id),
    }),
  });

  // Auth headers are attached at render time so thumbnails keep working after a token rotation.
  const galleryItems = feedItems.flatMap((item) => {
    const server = serversById.get(item.serverId);
    return server ? hydrateGalleryItem(item, server, server.client.getAuthHeaders()) : [];
  });
  const serverErrors = [
    ...groupErrors,
    ...feedErrors.filter((error) => !groupErrors.some((groupError) => groupError.serverId === error.serverId)),
    ...trashedAlbumErrors.filter(
      (error) =>
        !groupErrors.some((groupError) => groupError.serverId === error.serverId) &&
        !feedErrors.some((feedError) => feedError.serverId === error.serverId)
    ),
  ];
  const photos = galleryItems.filter((item): item is GalleryPhotoItem => item.type === 'photo');
  const selectedItems = Object.values(selectedItemMap);
  const selectedPhotos = selectedItems.filter((item): item is GalleryPhotoItem => item.type === 'photo');
  const selectedAlbums = selectedItems.filter((item): item is GalleryAlbumItem => item.type === 'album');
  const selectedItemKeys = new Set(Object.keys(selectedItemMap));
  const hasAlbumSelection = selectedAlbums.length > 0;
  const selectedPhotoGroups = servers
    .map((server) => ({
      server,
      photoIds: selectedPhotos.filter((photo) => photo.serverId === server.id).map((photo) => photo.id),
    }))
    .filter((group) => group.photoIds.length > 0);
  const selectedGroupKeys = new Set(selectedItems.map((item) => getGalleryGroupFilterKey(item.serverId, item.groupId)));
  const selectedGroup =
    selectedGroupKeys.size === 1
      ? (groups.find((group) => getGalleryGroupFilterKey(group.serverId, group.id) === [...selectedGroupKeys][0]) ??
        null)
      : null;
  const selectedServer = selectedGroup
    ? (servers.find((server) => server.id === selectedGroup.serverId) ?? null)
    : null;
  const selectedGroups = selectedItems.map((item) =>
    groups.find((group) => group.serverId === item.serverId && group.id === item.groupId)
  );
  const canEditSelection =
    selectedItems.length > 0 && selectedGroups.every((group) => Boolean(group && canEditGroup(group)));
  const canAdminSelection =
    selectedItems.length > 0 && selectedGroups.every((group) => Boolean(group && canAdminGroup(group)));
  const writableGroups = groups.filter(canEditGroup);
  const includedWritableGroups = includedGroups.filter(canEditGroup);
  const includedAdminGroups = includedGroups.filter(canAdminGroup);
  const currentAlbumGroup = currentAlbum
    ? groups.find((group) => group.serverId === currentAlbum.serverId && group.id === currentAlbum.groupId)
    : null;
  const selectedCurrentAlbumPhotos = currentAlbum
    ? selectedPhotos.filter((photo) => photo.parentAlbumId === currentAlbum.id)
    : [];
  const canCreateAlbum = currentAlbum
    ? Boolean(currentAlbumGroup && canEditGroup(currentAlbumGroup))
    : writableGroups.length > 0;
  const canEditAlbum = Boolean(currentAlbumGroup && canEditGroup(currentAlbumGroup));
  const canRemoveFromAlbum = Boolean(
    currentAlbum &&
      currentAlbumGroup &&
      canEditGroup(currentAlbumGroup) &&
      selectedCurrentAlbumPhotos.length > 0 &&
      selectedCurrentAlbumPhotos.every(
        (photo) => photo.serverId === currentAlbum.serverId && photo.groupId === currentAlbum.groupId
      )
  );
  const isSelectionMode = selectedItems.length > 0;
  const galleryGroups = groupGalleryItems(galleryItems, effectiveGroupBy, groupFormatters);
  const lightboxImages: GalleryLightboxItem[] = photos
    .filter((item) => item.displayable !== false)
    .map((item) => ({
      key: `${item.serverId}:${item.id}`,
      uri: `${item.baseUrl}${item.previewPath}`,
      headers: item.headers,
      serverId: item.serverId,
      mediaId: item.id,
    }));
  const photoIndexByKey = new Map(lightboxImages.map((item, index) => [item.key, index]));

  const refreshGalleryQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['gallery'] });
    void queryClient.invalidateQueries({ queryKey: ['albums'] });
    void queryClient.invalidateQueries({ queryKey: ['album-search'] });
    // The server page stays mounted in the tab navigator, so it won't refetch on its own.
    void queryClient.invalidateQueries({ queryKey: ['server-gallery-stats'] });
  };

  const {
    mutate: restoreAlbum,
    isPending: isRestoringAlbum,
    variables: restoringAlbum,
  } = useMutation({
    mutationFn: ({ album, server }: { album: TrashedAlbum; server: ServerConnectionWithClient }) =>
      server.client.album.restore(album.id),
    onSuccess: (_, { album }) => {
      toast.success(t('gallery.toasts.restoreAlbumSuccess', { name: album.name }));
      refreshGalleryQueries();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t('gallery.toasts.restoreAlbumFailure'));
    },
  });

  const handleToggleItemSelection = (item: GalleryItem) => {
    const key = `${item.serverId}:${item.id}`;
    setSelectedItemMap((current) => {
      if (current[key]) {
        const next = { ...current };
        delete next[key];
        return next;
      }

      return {
        ...current,
        [key]: item,
      };
    });
  };

  const handleClearSelection = () => {
    setSelectedItemMap({});
  };

  const handleToggleIncludedGroup = (groupKey: string) => {
    const group = groups.find((item) => getGalleryGroupFilterKey(item.serverId, item.id) === groupKey);
    if (group) toggleGroup(group);
  };

  const handleOpenAlbum = (item: GalleryAlbumItem) => {
    if (!isTrashMode) {
      setAlbumPath((current) => [
        ...current,
        {
          id: item.id,
          name: item.name,
          serverId: item.serverId,
          label: item.label,
          groupId: item.groupId,
        },
      ]);
      setSelectedPhotoIndex(null);
    }
  };

  const handleNavigateToRoot = () => {
    setAlbumPath([]);
    setSelectedPhotoIndex(null);
  };

  const handleNavigateToAlbum = (index: number) => {
    setAlbumPath((current) => current.slice(0, index + 1));
    setSelectedPhotoIndex(null);
  };

  const handleSearchAlbumSelect = (album: AlbumSearchItem) => {
    setAlbumPath(
      album.path.map((pathItem) => ({
        ...pathItem,
        serverId: album.serverId,
        label: album.label,
        groupId: album.groupId,
      }))
    );
    setSelectedPhotoIndex(null);
    clearSearch();
  };

  const handleRestoreAlbum = (album: TrashedAlbum) => {
    const server = serversById.get(album.serverId);
    if (!server) {
      toast.error(t('gallery.errors.noActiveServers'));
      return;
    }

    restoreAlbum({ album, server });
  };

  const handleOpenDeleteAlbumModal = () => {
    const server = currentAlbum ? serversById.get(currentAlbum.serverId) : undefined;
    if (!currentAlbum || !server) {
      return;
    }

    openModal(
      <GalleryDeleteAlbumModal
        server={server}
        album={{ id: currentAlbum.id, name: currentAlbum.name }}
        onDeleted={() => {
          setAlbumPath((current) => current.slice(0, -1));
          setSelectedPhotoIndex(null);
        }}
      />
    );
  };

  const handleOpenManageAlbumModal = (mode: 'rename' | 'move') => {
    const server = currentAlbum ? serversById.get(currentAlbum.serverId) : undefined;
    if (!currentAlbum || !currentAlbumGroup || !server) {
      return;
    }

    openModal(
      <GalleryManageAlbumModal
        mode={mode}
        server={server}
        album={{
          id: currentAlbum.id,
          name: currentAlbum.name,
          groupId: currentAlbum.groupId,
          groupName: currentAlbumGroup.name,
          parentId: albumPath.length > 1 ? albumPath[albumPath.length - 2].id : null,
        }}
        onRenamed={(updatedAlbum) => {
          setAlbumPath((current) =>
            current.map((entry, index) =>
              index === current.length - 1 ? { ...entry, name: updatedAlbum.name } : entry
            )
          );
          refreshGalleryQueries();
        }}
        onMoved={(updatedAlbum, parentPath) => {
          setAlbumPath([
            ...parentPath.map((pathItem) => ({
              ...pathItem,
              serverId: currentAlbum.serverId,
              label: currentAlbum.label,
              groupId: currentAlbum.groupId,
            })),
            {
              id: updatedAlbum.id,
              name: updatedAlbum.name,
              serverId: currentAlbum.serverId,
              label: currentAlbum.label,
              groupId: currentAlbum.groupId,
            },
          ]);
          setSelectedPhotoIndex(null);
          refreshGalleryQueries();
        }}
      />
    );
  };

  const albumSearchOptions = albumSearchResults
    .filter((album) => {
      const group = groups.find((candidate) => candidate.serverId === album.serverId && candidate.id === album.groupId);
      return !group || isGroupIncluded(group);
    })
    .map((album) => (
      <AlbumSearchResult key={`${album.serverId}:${album.id}`} onPress={() => handleSearchAlbumSelect(album)}>
        <Icon.Folder color={colors.text.brand} size={18} aria-hidden />
        <AlbumSearchDetails>
          <Text numberOfLines={1}>{album.name}</Text>
          <Text.Caption color={theme.colors.text.secondary} numberOfLines={1}>
            {album.path.map((pathItem) => pathItem.name).join(' / ')}
          </Text.Caption>
        </AlbumSearchDetails>
      </AlbumSearchResult>
    ));

  const confirmAction = (title: string, message: string) =>
    Platform.OS === 'web'
      ? Promise.resolve(typeof window === 'undefined' ? true : window.confirm(message))
      : new Promise<boolean>((resolve) => {
          let finished = false;
          const finish = (value: boolean) => {
            if (!finished) {
              finished = true;
              resolve(value);
            }
          };

          Alert.alert(
            title,
            message,
            [
              { text: t('common.actions.cancel'), style: 'cancel', onPress: () => finish(false) },
              { text: t('common.actions.continue'), style: 'destructive', onPress: () => finish(true) },
            ],
            { cancelable: true, onDismiss: () => finish(false) }
          );
        });

  const runServerTasks = async ({
    action,
    tasks,
    confirm,
    messages,
    onSuccess,
  }: {
    action: PendingAction;
    tasks: { serverId: string; photoIds: string[]; run: () => Promise<{ count: number }> }[];
    confirm?: { title: string; message: string };
    messages: { success: (count: number) => string; failure: (count: number) => string; empty?: string };
    onSuccess: (successful: { serverId: string; photoIds: string[] }[]) => void;
  }) => {
    if (!tasks.length) {
      return;
    }

    if (confirm && !(await confirmAction(confirm.title, confirm.message))) {
      return;
    }

    setPendingAction(action);

    const settled = await Promise.allSettled(tasks.map(async (task) => ({ ...task, count: (await task.run()).count })));
    const successful = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const successCount = successful.reduce((total, result) => total + result.count, 0);
    const failedCount = settled.length - successful.length;

    if (successCount > 0) {
      onSuccess(successful);
      toast.success(messages.success(successCount));
    } else if (failedCount === 0 && messages.empty) {
      toast.info(messages.empty);
    }

    if (failedCount > 0) {
      toast.error(messages.failure(failedCount));
    }

    setPendingAction(null);
  };

  const handleSelectedPhotoAction = (action: SelectedPhotoAction) => {
    if (action === 'remove-from-album') {
      if (!currentAlbum || selectedPhotos.length === 0) {
        return;
      }
      if (!canRemoveFromAlbum) {
        toast.error(t('gallery.singleGroupRequired'));
        return;
      }
    } else {
      if (hasAlbumSelection) {
        toast.error(mixedSelectionReason);
        return;
      }
      if (selectedPhotos.length === 0) {
        return;
      }
      if (action === 'delete-permanently' ? !canAdminSelection : !canEditSelection) {
        toast.error(t('gallery.singleGroupRequired'));
        return;
      }
    }

    const config = selectedActions[action];
    const photosForAction = action === 'remove-from-album' ? selectedCurrentAlbumPhotos : selectedPhotos;
    const photoIdsByServer = new Map<string, string[]>();
    for (const photo of photosForAction) {
      photoIdsByServer.set(photo.serverId, [...(photoIdsByServer.get(photo.serverId) ?? []), photo.id]);
    }

    return runServerTasks({
      action,
      tasks: selectedPhotoGroups.flatMap(({ server }) => {
        const photoIds = photoIdsByServer.get(server.id) ?? [];
        return photoIds.length ? [{ serverId: server.id, photoIds, run: () => config.run(server, photoIds) }] : [];
      }),
      confirm: config.confirm?.(photosForAction.length),
      messages: config,
      onSuccess: (successful) => {
        const successfulKeys = new Set(
          successful.flatMap(({ serverId, photoIds }) => photoIds.map((photoId) => `${serverId}:${photoId}`))
        );

        setSelectedItemMap((current) =>
          Object.fromEntries(Object.entries(current).filter(([key]) => !successfulKeys.has(key)))
        );
        setSelectedPhotoIndex(null);
        refreshGalleryQueries();
      },
    });
  };

  const handleAllTrashAction = (action: AllTrashAction) => {
    if (hasAlbumSelection) {
      toast.error(mixedSelectionReason);
      return;
    }

    const config = allTrashActions[action];
    const groupsForAction = action === 'restore-all' ? includedWritableGroups : includedAdminGroups;

    return runServerTasks({
      action,
      tasks: scopedServers.flatMap((server) => {
        const groupIds = groupsForAction.filter((group) => group.serverId === server.id).map((group) => group.id);
        return groupIds.length ? [{ serverId: server.id, photoIds: [], run: () => config.run(server, groupIds) }] : [];
      }),
      confirm: config.confirm,
      messages: config,
      onSuccess: () => {
        handleClearSelection();
        setSelectedPhotoIndex(null);
        refreshGalleryQueries();
      },
    });
  };

  const albumBreadcrumbItems = currentAlbum
    ? [
        {
          key: 'gallery-root',
          label: t('navigation.gallery'),
          onPress: handleNavigateToRoot,
        },
        ...albumPath.map((album, index) => ({
          key: `${album.serverId}:${album.id}`,
          label: album.name,
          onPress: index === albumPath.length - 1 ? undefined : () => handleNavigateToAlbum(index),
        })),
      ]
    : [];

  const handleOpenCreateAlbumModal = () => {
    if (hasAlbumSelection) {
      toast.error(mixedSelectionReason);
      return;
    }
    if (selectedPhotos.length > 0 && (!selectedServer || !selectedGroup || !canEditSelection)) {
      toast.error(t('gallery.errors.createAlbumDifferentGroup'));
      return;
    }

    const candidateServers =
      selectedPhotos.length > 0 && selectedServer ? [selectedServer] : currentAlbum ? scopedServers : servers;

    if (!candidateServers.length) {
      toast.error(t('gallery.errors.noActiveServers'));
    } else
      openModal(
        <GalleryCreateAlbumModal
          servers={candidateServers}
          groups={groups.filter((group) => candidateServers.some((server) => server.id === group.serverId))}
          parentAlbum={
            currentAlbum
              ? {
                  id: currentAlbum.id,
                  name: currentAlbum.name,
                  serverId: currentAlbum.serverId,
                  groupId: currentAlbum.groupId,
                }
              : null
          }
          selectedPhotos={selectedPhotos}
          onCreated={() => (selectedPhotos.length > 0 ? setSelectedItemMap({}) : refreshGalleryQueries())}
        />
      );
  };

  const handleOpenAddToAlbumModal = () => {
    if (hasAlbumSelection) {
      toast.error(mixedSelectionReason);
      return;
    }
    if (selectedPhotos.length) {
      if (!selectedServer || !selectedGroup || !canEditSelection) {
        toast.error(t('gallery.errors.addToAlbumDifferentGroup'));
      } else
        openModal(
          <GalleryAddToAlbumModal
            server={selectedServer}
            groupId={selectedGroup.id}
            groupName={selectedGroup.name}
            selectedPhotos={selectedPhotos}
            onAdded={() => {
              setSelectedItemMap({});
              refreshGalleryQueries();
            }}
          />
        );
    }
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    galleryScrollMetricsRef.current = {
      contentHeight: contentSize.height,
      offsetY: contentOffset.y,
      viewportHeight: layoutMeasurement.height,
    };

    if (hasMorePhotos) {
      const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
      if (distanceFromBottom <= LOAD_MORE_THRESHOLD_PX) {
        loadMore();
      }
    }
  };

  const handleScrollLayout = (event: NativeSyntheticEvent<{ layout: { height: number } }>) => {
    galleryScrollMetricsRef.current.viewportHeight = event.nativeEvent.layout.height;
  };

  const handleScrollContentSizeChange = (_contentWidth: number, contentHeight: number) => {
    galleryScrollMetricsRef.current.contentHeight = contentHeight;
  };

  const handleScrollToOffset = (offsetY: number) => {
    galleryScrollViewRef.current?.scrollTo({ y: offsetY, animated: false });
  };

  const { mutate: uploadFiles, isPending: isUploading } = useMutation({
    mutationKey: ['gallery-upload'],
    mutationFn: async ({ files, target }: { files: File[]; target: GroupListItem }) => {
      const targetServer = servers.find((server) => server.id === target.serverId);
      if (!targetServer) {
        throw new Error(t('gallery.errors.noActiveServers'));
      }

      const orderedFiles = [...files].sort(
        (left, right) =>
          Number(/\.(?:xmp|json|aae|mov|mp4)$/i.test(left.name)) -
          Number(/\.(?:xmp|json|aae|mov|mp4)$/i.test(right.name))
      );
      const settled: PromiseSettledResult<unknown>[] = [];
      for (const file of orderedFiles) {
        try {
          settled.push({
            status: 'fulfilled',
            value: await targetServer.client.photo.uploadFile(target.id, file, file.name),
          });
        } catch (reason) {
          settled.push({ status: 'rejected', reason });
        }
      }

      const successCount = settled.filter((item) => item.status === 'fulfilled').length;
      const failedCount = settled.length - successCount;
      return { successCount, failedCount };
    },
    onSuccess: ({ successCount, failedCount }) => {
      if (successCount > 0) {
        toast.success(t('gallery.toasts.uploadSuccess', { fileCount: `${successCount} ${t('common.nouns.files')}` }));
      }
      if (failedCount > 0) {
        toast.error(t('gallery.toasts.uploadFailedCount', { fileCount: `${failedCount} ${t('common.nouns.files')}` }));
      }
      refreshGalleryQueries();
    },
    onError: () => {
      toast.error(t('gallery.toasts.uploadFailed'));
    },
  });

  const handleUploadButtonPress = () => {
    if (Platform.OS !== 'web') {
      toast.error(t('gallery.toasts.uploadWebOnly'));
      return;
    }
    if (!writableGroups.length) {
      toast.error(t('gallery.uploadModal.noWritableGroups'));
      return;
    }

    openModal(
      <GalleryUploadModal
        groups={writableGroups}
        serverLabels={Object.fromEntries(servers.map((server) => [server.id, server.label]))}
        onSelect={(group) => {
          uploadTargetRef.current = group;
          uploadInputRef.current?.click();
        }}
      />
    );
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;
    const target = uploadTargetRef.current;
    if (selected?.length && target) {
      uploadFiles({ files: Array.from(selected), target });
      event.target.value = '';
    }
  };

  const header = (
    <GalleryBrowserHeader
      isTrashMode={isTrashMode}
      title={isTrashMode ? t('navigation.trash') : currentAlbum ? currentAlbum.name : t('navigation.gallery')}
      breadcrumbItems={albumBreadcrumbItems}
      albumSearch={
        isTrashMode
          ? undefined
          : {
              value: albumSearchQuery,
              options: albumSearchOptions,
              onChangeText: searchAlbums,
              placeholder: t('gallery.searchAlbumsPlaceholder'),
            }
      }
      viewModeOptions={galleryViewModeOptions}
      viewMode={effectiveViewMode}
      onViewModeChange={setViewMode}
      groupByOptions={groupByOptions}
      groupBy={effectiveGroupBy}
      onGroupByChange={setGroupBy}
      groupFilter={{
        options: groupFilterOptions,
        includedKeys: includedGroupKeys,
        title: t('gallery.groupFilter.title'),
        includeLabel: t('gallery.groupFilter.include'),
        emptyLabel: t('gallery.groupFilter.empty'),
        onToggleIncluded: handleToggleIncludedGroup,
      }}
      isSelectionMode={isSelectionMode}
      selectedItemCountLabel={t('gallery.selectionCount', { itemCount: formatItemCount(selectedItems.length) })}
      hasAlbumSelection={hasAlbumSelection}
      mixedSelectionReason={mixedSelectionReason}
      hasSelectedGroup={Boolean(selectedGroup)}
      showRemoveFromAlbum={Boolean(currentAlbum && selectedPhotos.length > 0)}
      canRemoveFromAlbum={canRemoveFromAlbum}
      canEditSelection={canEditSelection}
      canAdminSelection={canAdminSelection}
      canUpload={writableGroups.length > 0}
      canCreateAlbum={canCreateAlbum}
      canDeleteAlbum={canEditAlbum}
      canEditAlbum={canEditAlbum}
      canRestoreAll={includedWritableGroups.length > 0}
      canDeleteAll={includedAdminGroups.length > 0}
      pendingAction={pendingAction}
      serverCount={isTrashMode ? scopedServers.length : servers.length}
      isUploading={isUploading}
      onCreateAlbum={handleOpenCreateAlbumModal}
      onDeleteAlbum={handleOpenDeleteAlbumModal}
      onRenameAlbum={() => handleOpenManageAlbumModal('rename')}
      onMoveAlbum={() => handleOpenManageAlbumModal('move')}
      onUpload={handleUploadButtonPress}
      onClearSelection={handleClearSelection}
      onAddToAlbum={handleOpenAddToAlbumModal}
      onRemoveFromAlbum={() => void handleSelectedPhotoAction('remove-from-album')}
      onTrashSelected={() => void handleSelectedPhotoAction('trash')}
      onRestoreSelected={() => void handleSelectedPhotoAction('restore')}
      onDeleteSelectedPermanently={() => void handleSelectedPhotoAction('delete-permanently')}
      onRestoreAll={() => void handleAllTrashAction('restore-all')}
      onDeleteAll={() => void handleAllTrashAction('delete-all')}
    />
  );

  return (
    <BaseLayout
      onScroll={handleScroll}
      onLayout={handleScrollLayout}
      onContentSizeChange={handleScrollContentSizeChange}
      scrollEventThrottle={16}
      header={header}
      scrollerRef={galleryScrollViewRef}
    >
      {!isTrashMode && Platform.OS === 'web' ? (
        <input ref={uploadInputRef} type="file" multiple onChange={handleFileInputChange} style={{ display: 'none' }} />
      ) : null}

      <ServerErrors errors={serverErrors} />

      {isPending || (isTrashMode && isLoadingTrashedAlbums) ? (
        <Text color={theme.colors.text.secondary}>{t('gallery.loading')}</Text>
      ) : null}
      {!isPending &&
      !(isTrashMode && isLoadingTrashedAlbums) &&
      galleryItems.length === 0 &&
      (!isTrashMode || visibleTrashedAlbums.length === 0) ? (
        <Text color={theme.colors.text.secondary}>
          {isTrashMode
            ? t('gallery.empty.trash')
            : currentAlbum
              ? t('gallery.empty.album')
              : t('gallery.empty.library')}
        </Text>
      ) : null}

      {isTrashMode && visibleTrashedAlbums.length > 0 ? (
        <TrashAlbumList>
          <Text.H3>{t('gallery.trashAlbums.title')}</Text.H3>
          {visibleTrashedAlbums.map((album) => {
            const server = serversById.get(album.serverId);
            const group = groups.find(
              (candidate) => candidate.serverId === album.serverId && candidate.id === album.groupId
            );
            const albumKey = `${album.serverId}:${album.id}`;
            const isRestoring =
              isRestoringAlbum &&
              restoringAlbum?.album.id === album.id &&
              restoringAlbum.album.serverId === album.serverId;

            return (
              <TrashAlbumCard key={albumKey}>
                <Icon.Folder color={colors.text.brand} size={24} aria-hidden />
                <TrashAlbumDetails>
                  <Text.M numberOfLines={1}>{album.name}</Text.M>
                  <Text.Caption color={theme.colors.text.secondary} numberOfLines={1}>
                    {[album.groupName, server?.label].filter(Boolean).join(' / ')}
                  </Text.Caption>
                </TrashAlbumDetails>
                <Button
                  variant="secondary"
                  size="small"
                  onPress={() => handleRestoreAlbum(album)}
                  loading={isRestoring}
                  disabled={isRestoringAlbum || !server || !group || !canEditGroup(group)}
                >
                  <Icon.Check size={16} color={colors.text.default} aria-hidden />
                  {t('gallery.actions.restoreAlbum')}
                </Button>
              </TrashAlbumCard>
            );
          })}
        </TrashAlbumList>
      ) : null}

      <GalleryGrid
        galleryGroups={galleryGroups}
        columnCount={columnCount}
        isSelectionMode={isSelectionMode}
        photoIndexByKey={photoIndexByKey}
        selectedItemKeys={selectedItemKeys}
        scrollViewRef={galleryScrollViewRef}
        scrollMetricsRef={galleryScrollMetricsRef}
        onOpenAlbum={handleOpenAlbum}
        onSelectPhoto={setSelectedPhotoIndex}
        onToggleItemSelection={handleToggleItemSelection}
        onScrollToOffset={handleScrollToOffset}
      />

      {!isPending && hasMorePhotos && !isLoadingMore ? (
        <Text center color={theme.colors.text.secondary}>
          {t('gallery.scrollToLoadMore')}
        </Text>
      ) : null}
      {isLoadingMore ? (
        <Text center color={theme.colors.text.secondary}>
          {t('gallery.loadingMore')}
        </Text>
      ) : null}

      <GalleryLightbox
        images={lightboxImages}
        index={selectedPhotoIndex}
        onClose={() => setSelectedPhotoIndex(null)}
        onIndexChange={setSelectedPhotoIndex}
      />
    </BaseLayout>
  );
}
