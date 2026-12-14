import { BaseLayout } from '@/components/base-layout';
import { GalleryBrowserHeader } from '@/components/gallery/GalleryBrowserHeader';
import {
  GalleryGrid,
  type GalleryAlbumItem,
  type GalleryDevicePhotoItem,
  type GalleryGroup,
  type GalleryGridHandle,
  type GalleryItem,
  type GalleryPhotoItem,
  type GalleryScrollMetrics,
} from '@/components/gallery/GalleryBrowserGrid';
import {
  GalleryAddToAlbumModal,
  GalleryCreateAlbumModal,
  GalleryDeleteAlbumModal,
  GalleryManageAlbumModal,
  GalleryTrashSelectionModal,
  type GallerySelectionActionResult,
} from '@/components/modals/GalleryAlbum.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { UploadPickerModal } from '@/components/modals/UploadPicker.modal';
import { DeviceMediaUploadDestinationModal } from '@/components/modals/DeviceMediaUploadDestination.modal';
import { DeviceMediaPermissionModal } from '@/components/modals/DeviceMediaPermission.modal';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import type { DeviceMediaSyncProfile } from '@/utils/device-media-sync-state';
import { toast } from '@repo/shared/native/toast';
import { resolveAppLanguage } from '@/i18n';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { useAlbumSearch, type AlbumSearchItem } from '@/hooks/useAlbumSearch';
import { GALLERY_PAGE_SIZE, useGalleryFeed } from '@/hooks/useGalleryFeed';
import { getListState } from '@/utils/list-state';
import { useDeviceMediaGallery, useGalleryPairReservations } from '@/hooks/useDeviceMediaGallery';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { invalidateDeviceMediaMatches } from '@/lib/device-media-store';
import { ClientStatus } from '@/api/_client';
import { getDeviceMediaSourceId, type DeviceMediaItem } from '@/lib/device-media-library';
import { isDeviceMediaUploadTerminal } from '@/utils/device-media-upload-state';
import {
  getDeviceMediaGalleryBadgeStatus,
  getDeviceMediaPermissionMode,
  shouldAutoRequestDeviceMediaPermission,
  shouldDisableDeviceMediaAfterPermission,
  type DeviceMediaGalleryBadgeStatus,
} from '@/utils/device-media-status';
import { canAdminGroup, canEditGroup, getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { useServerQueries } from '@/hooks/useServerQueries';
import { tApiErr } from '@/i18n/translate';
import {
  getFileMimeType,
  type AlbumResponse,
  type GalleryImageResponse,
  type GalleryViewMode,
} from '@repo/shared/common';
import {
  Button,
  EmptyState,
  Icon,
  LoadingState,
  Select,
  Text,
  outlineOffset,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { endOfWeek, format, startOfWeek } from 'date-fns';
import { enUS, pl } from 'date-fns/locale';
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppState,
  BackHandler,
  Linking,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import styled from 'styled-components/native';
import { type MediaViewerSource } from '@/components/media/MediaViewer.types';
import { useIsFocused } from 'expo-router';
import { MediaViewer } from '@/components/media/MediaViewer';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { getGalleryUploadEntry } from '@/utils/gallery-upload';
import {
  groupGalleryItems,
  indexGalleryPhotos,
  mergeGalleryPairs,
  mergeGalleryFeedSources,
} from '@/utils/gallery-feed-merge';

const AlbumSearchResult = styled.Pressable<{ $focused: boolean }>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  border-width: ${theme.borderWeight[25]};
  border-color: ${({ $focused }) => ($focused ? theme.colors.primary.default : 'transparent')};
  background-color: ${({ $focused }) => ($focused ? theme.colors.surface.stronger : 'transparent')};
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.stronger};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('-2px')}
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
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.medium};
`;

const TrashAlbumDetails = styled.View`
  flex: 1;
  min-width: 180px;
  gap: ${theme.spacing[50]};
`;

const DeviceMediaControls = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.weak};
`;

const DeviceMediaRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const DeviceMediaMessage = styled(Text.S)`
  flex: 1;
  color: ${theme.colors.text.secondary};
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

type SelectedPhotoAction = 'trash' | 'restore' | 'delete-permanently' | 'remove-from-album';

type AllTrashAction = 'restore-all' | 'delete-all';

type PendingAction = SelectedPhotoAction | AllTrashAction | null;

type LabelledOption<T extends string> = {
  label: string;
  value: T;
};

const LOAD_MORE_THRESHOLD_PX = 720;
// A 60-tile window can need two Camera Roll pages and one server page.
const nextWindow = (start = 0) => ({ start, target: start + GALLERY_PAGE_SIZE, remaining: 3 });

const hydrateGalleryItem = (
  item: GalleryImageResponse,
  server: ServerConnectionWithClient,
  headers: Record<string, string>
): GalleryItem[] => {
  const base = {
    ...item,
    serverId: server.id,
    accountId: server.client.account?.id,
    baseUrl: server.baseUrl,
    label: server.label,
    headers,
  };

  if (item.type === 'album') {
    return item.name ? [{ ...base, type: 'album', name: item.name }] : [];
  }

  return item.imagePath && item.previewPath
    ? [
        {
          ...base,
          type: 'photo',
          imagePath: item.imagePath,
          previewPath: item.previewPath,
        },
      ]
    : [];
};

const hydrateDeviceGalleryItem = (
  item: DeviceMediaItem,
  label: string,
  badgeStatus?: DeviceMediaGalleryBadgeStatus
): GalleryDevicePhotoItem => {
  const capturedAtMs = item.creationTime ?? item.modificationTime;
  const modifiedAtMs = item.modificationTime;
  return {
    type: 'device-photo',
    id: item.id,
    serverId: 'device',
    label,
    localUri: item.uri,
    filename: item.filename,
    mimeType: getFileMimeType(item.filename),
    size: item.size,
    capturedAt: capturedAtMs === null ? null : new Date(capturedAtMs),
    createdAt: new Date(capturedAtMs ?? modifiedAtMs ?? 0),
    modifiedAt: modifiedAtMs === null ? null : new Date(modifiedAtMs),
    badgeStatus,
    displayable: Boolean(item.uri),
    deviceItem: item,
  };
};

export function GalleryBrowser({ mode = 'gallery' }: { mode?: GalleryBrowserMode }) {
  // Keep runtime progress updates out of the photo tree. Only album mappings need the profile.
  const { profile } = useDeviceMediaSync();
  return <GalleryContent mode={mode} syncProfile={profile} />;
}

type GalleryContentProps = { mode: GalleryBrowserMode; syncProfile: DeviceMediaSyncProfile };

const GalleryContent = memo(function GalleryContent({ mode, syncProfile }: GalleryContentProps) {
  const isTrashMode = mode === 'trash';
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { servers, filteredServers, defaultServer, allServers } = useServerContext();
  const isFocused = useIsFocused();
  // Keep an inactive tab's tree stable so visibility toggles cannot remount and reload its thumbnails.
  const focusedServersRef = useRef(filteredServers);
  if (isFocused) focusedServersRef.current = filteredServers;
  const galleryServers = focusedServersRef.current;
  const { openModal } = useModal();
  const {
    startUploads: startDeviceMediaUploads,
    hasActiveUploads: hasActiveDeviceMediaUploads,
    items: deviceUploads,
  } = useDeviceMediaUpload();
  const { hasActiveUploads: hasActiveFileUploads } = useFileUpload();
  const {
    clearSearch,
    query: albumSearchQuery,
    results: albumSearchResults,
    searchAlbums,
  } = useAlbumSearch({
    enabled: isFocused,
    serverScope: galleryServers,
  });
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const galleryScrollViewRef = useRef<ScrollView>(null);
  const galleryGridRef = useRef<GalleryGridHandle>(null);
  const galleryScrollMetricsRef = useRef<GalleryScrollMetrics & { pendingAnchorFeed?: string }>({
    contentHeight: 0,
    offsetY: 0,
    viewportHeight: 0,
  });
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const [mixedWindow, setMixedWindow] = useState(() => nextWindow());
  const [viewMode, setViewMode] = useState<GalleryViewMode>('photos-and-albums');
  const [albumPath, setAlbumPath] = useState<AlbumPathEntry[]>([]);
  const [viewerKey, setViewerKey] = useState<string | null>(null);
  const [selectedItemMap, setSelectedItemMap] = useState<Record<string, GalleryItem>>({});
  const [lastFocusedItemKey, setLastFocusedItemKey] = useState<string | null>(null);
  const [focusedAlbumSearchKey, setFocusedAlbumSearchKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [showDeviceMedia, setShowDeviceMedia] = useState(!isTrashMode && Platform.OS !== 'web' && !Platform.isTV);
  const autoPermissionRequestedRef = useRef(false);
  const awaitingPermissionSettingsRef = useRef(false);
  const [deviceMediaServerId, setDeviceMediaServerId] = useState(defaultServer?.id ?? filteredServers[0]?.id ?? '');
  const isTv = Platform.isTV;
  const {
    groups,
    groupErrors,
    isGroupsFetching,
    includedGroups,
    isGroupIncluded,
    handleToggleIncludedGroup: toggleGroup,
  } = useGroupList({ enabled: isFocused, serverScope: galleryServers });

  const currentAlbum = isTrashMode || albumPath.length === 0 ? null : albumPath[albumPath.length - 1];
  const deviceTargets = [
    ...galleryServers,
    ...allServers.filter(
      ({ hidden, client }) =>
        !hidden && !client.serverDisabled && client.status === ClientStatus.ERROR && client.account?.id
    ),
  ];
  const deviceMediaServer = deviceTargets.find((server) => server.id === deviceMediaServerId) ?? deviceTargets[0];
  const deviceMedia = useDeviceMediaGallery({
    enabled:
      isFocused &&
      !isTv &&
      Platform.OS !== 'web' &&
      !isTrashMode &&
      !currentAlbum &&
      showDeviceMedia &&
      viewMode !== 'albums-only',
    server: deviceMediaServer,
  });
  const deviceMediaPermissionMode = getDeviceMediaPermissionMode(
    deviceMedia.permission && {
      granted: deviceMedia.permission.granted,
      canAskAgain: deviceMedia.permission.canAskAgain,
      limited: deviceMedia.permission.status === 'limited',
    }
  );

  useEffect(() => {
    if (
      !isFocused ||
      !showDeviceMedia ||
      deviceMedia.capability !== 'available' ||
      !deviceMedia.permission ||
      deviceMedia.permission.granted
    ) {
      return;
    }

    if (shouldAutoRequestDeviceMediaPermission(deviceMedia.permission) && !autoPermissionRequestedRef.current) {
      if (AppState.currentState !== 'active') return;
      autoPermissionRequestedRef.current = true;
      void deviceMedia.requestPermission().then((permission) => {
        if (!permission?.granted) setShowDeviceMedia(false);
      });
      return;
    }

    if (shouldDisableDeviceMediaAfterPermission(deviceMedia.permission)) {
      setShowDeviceMedia(false);
    }
  }, [deviceMedia.capability, deviceMedia.permission, deviceMedia.requestPermission, isFocused, showDeviceMedia]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' || !awaitingPermissionSettingsRef.current) return;
      awaitingPermissionSettingsRef.current = false;
      void deviceMedia.refreshPermission().then((permission) => {
        if (permission?.granted) setShowDeviceMedia(true);
      });
    });
    return () => subscription.remove();
  }, [deviceMedia.refreshPermission]);

  useEffect(() => {
    if (!isTv) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (viewerKey !== null || albumPath.length === 0) return false;
      setAlbumPath((current) => current.slice(0, -1));
      return true;
    });
    return () => subscription.remove();
  }, [albumPath.length, isTv, viewerKey]);

  const appLanguage = resolveAppLanguage(i18n.language);
  const dateLocale = appLanguage === 'pl' ? pl : enUS;
  const formatPhotoCount = (count: number) => t('common.counts.photo', { count });
  const formatAlbumCount = (count: number) => t('common.counts.album', { count });
  const formatSelectionCount = (photoCount: number, albumCount: number) => {
    const photoLabel = photoCount ? formatPhotoCount(photoCount) : '';
    const albumLabel = albumCount ? formatAlbumCount(albumCount) : '';

    if (photoLabel && albumLabel) {
      return t('gallery.selectionCountMixed', { photoCount: photoLabel, albumCount: albumLabel });
    }

    return photoLabel || albumLabel;
  };
  const formatServerCount = (count: number) => t('common.counts.server', { count });
  const groupByOptions: LabelledOption<GroupBy>[] = [
    { label: t('gallery.groupBy.day'), value: 'day' },
    { label: t('gallery.groupBy.week'), value: 'week' },
    { label: t('gallery.groupBy.month'), value: 'month' },
    { label: t('gallery.groupBy.year'), value: 'year' },
    { label: t('gallery.groupBy.none'), value: 'none' },
  ];
  const galleryViewModeOptions: LabelledOption<GalleryViewMode>[] = [
    { label: t('gallery.viewModes.photosAndAlbums'), value: 'photos-and-albums' },
    { label: t('gallery.viewModes.photosOnly'), value: 'photos-only' },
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
      success: (count) => t('restoredPhotos', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.restoreFailure', { serverCount: formatServerCount(count) }),
    },
    'remove-from-album': {
      run: async (server, photoIds) => {
        if (!currentAlbum) {
          throw new Error(t('noActiveServerConnections'));
        }
        await server.client.album.removePhotos(currentAlbum.id, { photoIds });
        return { count: photoIds.length };
      },
      success: (count) => t('gallery.toasts.removeFromAlbumSuccess', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.removeFromAlbumFailure', { serverCount: formatServerCount(count) }),
      confirm: (count) => ({
        title: t('removeFromAlbum'),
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
        title: t('deletePermanently'),
        message: t('gallery.confirmations.deletePermanentMessage', { photoCount: formatPhotoCount(count) }),
      }),
    },
  };
  const allTrashActions: Record<
    AllTrashAction,
    {
      run: (server: ServerConnectionWithClient, groupIds: string[]) => Promise<{ count: number }>;
      success: (count: number, itemCounts: { photoCount: number; albumCount: number }) => string;
      failure: (count: number) => string;
      empty: string;
      confirm?: { title: string; message: string };
    }
  > = {
    'restore-all': {
      run: (server, groupIds) => server.client.photo.restoreAll({ groupIds }),
      success: (count) => t('restoredPhotos', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.toasts.allRestoreFailure', { serverCount: formatServerCount(count) }),
      empty: t('gallery.toasts.allRestoreEmpty'),
    },
    'delete-all': {
      run: (server, groupIds) => server.client.photo.removeAllTrashed({ groupIds }),
      success: (_count, { photoCount, albumCount }) =>
        t('gallery.toasts.allDeleteSuccess', {
          itemCount: formatSelectionCount(photoCount, albumCount),
        }),
      failure: (count) => t('gallery.toasts.allDeleteFailure', { serverCount: formatServerCount(count) }),
      empty: t('gallery.toasts.allDeleteEmpty'),
      confirm: {
        title: t('deleteEverythingPermanently'),
        message: t('gallery.confirmations.deleteAllMessage'),
      },
    },
  };
  const effectiveGroupBy = isTrashMode ? 'day' : groupBy;
  const effectiveViewMode = isTrashMode ? 'photos-only' : viewMode;
  const scopedServers = currentAlbum
    ? galleryServers.filter((server) => server.id === currentAlbum.serverId)
    : galleryServers;
  const visibleServerIds = JSON.stringify(galleryServers.map((server) => [server.id, server.client.account?.id]));
  const columnCount = Math.max(3, Math.floor(width / (width > theme.breakpointNumbers.md ? 250 : 190)));
  const serversById = new Map(servers.map((server) => [server.id, server]));
  const groupFilterOptions = groups.map((group) => ({
    key: getGroupKey(group),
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
  const includedGroupKeys = includedGroups.map(getGroupKey);
  const includedGroupKeySet = new Set(includedGroupKeys);
  const {
    data: trashedAlbums,
    isFetching: isFetchingTrashedAlbums,
    errors: trashedAlbumErrors,
  } = useServerQueries({
    resource: 'albums',
    servers: galleryServers,
    params: () => ['trash'],
    queryFn: (server) => server.client.album.findAll({ trash: true }),
    enabled: isFocused && isTrashMode,
  });
  const visibleTrashedAlbums = trashedAlbums.filter((album) => includedGroupKeySet.has(getGroupKey(album)));

  useEffect(() => {
    if (isTrashMode) {
      setAlbumPath([]);
      setGroupBy('day');
      setViewMode('photos-only');
      setShowDeviceMedia(false);
    }
  }, [isTrashMode]);

  useEffect(() => {
    if (currentAlbum) {
      setShowDeviceMedia(false);
    }
  }, [currentAlbum?.id]);

  useEffect(() => {
    if (!galleryServers.some((server) => server.id === deviceMediaServerId)) {
      setDeviceMediaServerId(defaultServer?.id ?? galleryServers[0]?.id ?? '');
    }
  }, [defaultServer?.id, deviceMediaServerId, visibleServerIds]);

  useEffect(() => {
    if (currentAlbum && scopedServers.length === 0) {
      setAlbumPath([]);
    }
  }, [currentAlbum, scopedServers.length]);

  useEffect(() => {
    setSelectedItemMap({});
    setViewerKey(null);
  }, [currentAlbum?.id, effectiveViewMode, excludedGroupFilterKey, isTrashMode, visibleServerIds]);

  const {
    feedKey,
    paused: feedPaused,
    items: feedItems,
    errors: feedErrors,
    hasMore: hasMorePhotos,
    isFetching,
    isPending,
    isLoadingMore,
    loadMore,
  } = useGalleryFeed({
    enabled: isFocused,
    preserveWindow: showDeviceMedia && !isTrashMode && !currentAlbum,
    servers: scopedServers,
    getRequest: (server) => ({
      viewMode: effectiveViewMode,
      parentAlbumId: isTrashMode ? undefined : currentAlbum?.id,
      trash: isTrashMode ? true : undefined,
      excludedGroupIds: excludedGroupIdsByServer.get(server.id),
    }),
  });

  // Auth headers are attached at render time so thumbnails keep working after a token rotation.
  const serverGalleryItems = feedItems.flatMap((item) => {
    const server = serversById.get(item.serverId);
    const hydrated = server ? hydrateGalleryItem(item, server, server.client.getAuthHeaders()) : [];
    if (item.type !== 'album' || item.serverId !== syncProfile.serverId) {
      return hydrated;
    }
    return hydrated.map((galleryItem) =>
      galleryItem.type === 'album' && syncProfile.mappings.some((mapping) => mapping.targetAlbumId === galleryItem.id)
        ? { ...galleryItem, syncMapped: true }
        : galleryItem
    );
  });
  const showDeviceItems =
    !isTv &&
    showDeviceMedia &&
    !isTrashMode &&
    !currentAlbum &&
    effectiveViewMode !== 'albums-only' &&
    Platform.OS !== 'web';
  const deviceGalleryItemCacheRef = useRef(new Map<string, GalleryDevicePhotoItem>());
  const deviceOrigin = t('deviceMedia.origin');
  const uploadsByAssetId = new Map<string, (typeof deviceUploads)[number]>();
  for (const upload of showDeviceItems ? deviceUploads : []) {
    if (upload.serverId !== deviceMediaServer?.id || upload.accountId !== deviceMediaServer.client.account?.id)
      continue;
    if (isDeviceMediaUploadTerminal(upload.status) || upload.status === 'suspended') continue;
    const id = upload.deviceItem.platformAssetId;
    // An active retry supersedes an older failure for the same asset.
    if ((upload.status === 'failed' || upload.status === 'collision') && uploadsByAssetId.has(id)) continue;
    uploadsByAssetId.set(id, upload);
  }
  const deviceGalleryItems = showDeviceItems
    ? deviceMedia.items.map((item) => {
        const status =
          deviceMedia.statuses[item.id] ?? (item.availability === 'available' ? 'unchecked' : 'unavailable');
        const upload = uploadsByAssetId.get(item.platformAssetId);
        const source = upload?.deviceItem;
        const sameVersion =
          source &&
          getDeviceMediaSourceId(source) === getDeviceMediaSourceId(item) &&
          source.components.length === item.components.length &&
          item.components.every((part, index) => {
            const queued = source.components[index];
            return (
              queued.identity === part.identity &&
              queued.role === part.role &&
              queued.modificationTime === part.modificationTime &&
              (queued.size === null || part.size === null || queued.size === part.size)
            );
          });
        const badgeStatus = getDeviceMediaGalleryBadgeStatus(status, sameVersion ? upload.status : undefined);
        const previous = badgeStatus === 'stale' ? deviceMedia.previous[item.id] : undefined;
        const cached = deviceGalleryItemCacheRef.current.get(item.id);
        if (
          cached?.deviceItem === item &&
          cached.label === deviceOrigin &&
          cached.previous === previous &&
          cached.badgeStatus === badgeStatus
        ) {
          return cached;
        }
        const hydrated = hydrateDeviceGalleryItem(item, deviceOrigin, badgeStatus);
        hydrated.previous = previous;
        deviceGalleryItemCacheRef.current.set(item.id, hydrated);
        return hydrated;
      })
    : [];
  // A grant can arrive before its first page. Wait for that page's pairs.
  const devicePending =
    showDeviceItems &&
    deviceMedia.loading &&
    !deviceMedia.items.length &&
    (!deviceMedia.permission || deviceMedia.permission.granted);
  const reservations = useGalleryPairReservations(
    deviceMedia,
    deviceMediaServer,
    showDeviceItems && isFocused ? serverGalleryItems : []
  );
  const mixedFeed: { hasMore: boolean; items: GalleryItem[]; nextSourceId?: string } = showDeviceItems
    ? mergeGalleryFeedSources(
        [
          {
            id: 'server',
            items: serverGalleryItems,
            hasMore: !deviceMedia.offline && hasMorePhotos,
            pending: !deviceMedia.offline && isPending && serverGalleryItems.length === 0,
          },
          {
            id: 'device',
            items: deviceGalleryItems,
            hasMore: deviceMedia.hasMore,
            pending: devicePending,
          },
        ],
        reservations.pairedServerCount
      )
    : { items: serverGalleryItems, hasMore: hasMorePhotos, nextSourceId: hasMorePhotos ? 'server' : undefined };
  const galleryItems = mergeGalleryPairs(
    mixedFeed.items,
    deviceMediaServer?.id ?? '',
    deviceMedia.statuses,
    deviceMedia.mediaIds,
    (server, local) =>
      server.type === 'photo' && local.type === 'device-photo'
        ? {
            ...server,
            capturedAt: local.capturedAt,
            createdAt: local.createdAt,
            deviceId: local.id,
            deviceItem: local.deviceItem,
            badgeStatus: local.badgeStatus,
          }
        : server,
    showDeviceItems ? reservations.reserved : undefined
  );
  const galleryPending =
    (isPending && !(showDeviceItems && deviceMedia.offline)) ||
    (showDeviceItems && deviceMedia.loading && deviceMedia.items.length === 0);
  const serverAvailable = !showDeviceItems || !deviceMedia.offline;
  const serverPaused = serverAvailable && feedPaused;
  const galleryLoadingMore =
    (serverAvailable && isLoadingMore) || (showDeviceItems && (deviceMedia.loadingMore || reservations.pending));
  const listState = getListState(
    galleryItems.length + (isTrashMode ? visibleTrashedAlbums.length : 0),
    galleryPending ||
      isFetching ||
      isGroupsFetching ||
      (isTrashMode && isFetchingTrashedAlbums) ||
      (showDeviceItems && deviceMedia.loading),
    galleryLoadingMore
  );

  const deviceInterrupted = showDeviceItems && deviceMedia.error === 'load' && deviceMedia.hasMore;
  const windowFull = galleryItems.length >= mixedWindow.target;
  const paused = serverPaused || (showDeviceItems && mixedWindow.remaining <= 0 && !windowFull);
  useEffect(() => {
    setMixedWindow(nextWindow());
  }, [feedKey, deviceMedia.loading, showDeviceItems]);

  useEffect(() => {
    if (
      !isFocused ||
      !showDeviceItems ||
      galleryPending ||
      !mixedFeed.hasMore ||
      galleryLoadingMore ||
      deviceMedia.loading ||
      deviceInterrupted ||
      paused ||
      windowFull
    ) {
      return;
    }
    if (mixedFeed.nextSourceId === 'device') {
      void deviceMedia.loadMore();
    } else if (mixedFeed.nextSourceId === 'server') {
      loadMore();
    }
    setMixedWindow((current) => ({ ...current, remaining: current.remaining - 1 }));
  }, [
    isFocused,
    deviceInterrupted,
    deviceMedia.loading,
    deviceMedia.loadMore,
    galleryLoadingMore,
    galleryPending,
    loadMore,
    mixedFeed.hasMore,
    mixedFeed.nextSourceId,
    paused,
    windowFull,
    showDeviceItems,
  ]);
  const serverErrors = [
    ...groupErrors,
    ...feedErrors.filter((error) => !groupErrors.some((groupError) => groupError.serverId === error.serverId)),
    ...trashedAlbumErrors.filter(
      (error) =>
        !groupErrors.some((groupError) => groupError.serverId === error.serverId) &&
        !feedErrors.some((feedError) => feedError.serverId === error.serverId)
    ),
  ];
  const photos = galleryItems.filter(
    (item): item is GalleryPhotoItem | GalleryDevicePhotoItem =>
      item.type === 'photo' || (item.type === 'device-photo' && Boolean(item.localUri))
  );
  const selectedItems = Object.values(selectedItemMap);
  const selectedPhotos = selectedItems.filter((item): item is GalleryPhotoItem => item.type === 'photo');
  const selectedDevicePhotos = selectedItems.filter(
    (item): item is GalleryDevicePhotoItem => item.type === 'device-photo'
  );
  const selectedAlbums = selectedItems.filter((item): item is GalleryAlbumItem => item.type === 'album');
  const selectedItemKeys = new Set(Object.keys(selectedItemMap));
  const selectedPhotoGroups = galleryServers
    .map((server) => ({
      server,
      photoIds: selectedPhotos.filter((photo) => photo.serverId === server.id).map((photo) => photo.id),
    }))
    .filter((group) => group.photoIds.length > 0);
  const selectedGroupKeys = new Set(
    selectedItems
      .filter((item): item is GalleryPhotoItem | GalleryAlbumItem => item.type !== 'device-photo')
      .map(getGroupKey)
  );
  const selectedGroup =
    selectedGroupKeys.size === 1
      ? (groups.find((group) => getGroupKey(group) === [...selectedGroupKeys][0]) ?? null)
      : null;
  const selectedServer = selectedGroup
    ? (servers.find((server) => server.id === selectedGroup.serverId) ?? null)
    : null;
  const selectedGroups = selectedItems.flatMap((item) =>
    item.type === 'device-photo'
      ? []
      : [groups.find((group) => group.serverId === item.serverId && group.id === item.groupId)]
  );
  const canEditSelection =
    selectedItems.length > 0 && selectedGroups.every((group) => Boolean(group && canEditGroup(group)));
  const canAdminSelection =
    selectedItems.length > 0 && selectedGroups.every((group) => Boolean(group && canAdminGroup(group)));
  const canTrashSelection = canEditSelection && (selectedAlbums.length === 0 || Boolean(selectedGroup));
  const selectionCount = formatSelectionCount(
    selectedPhotos.length + selectedDevicePhotos.length,
    selectedAlbums.length
  );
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
  const actionPending = pendingAction !== null;
  const galleryGroups = groupGalleryItems(
    galleryItems,
    effectiveGroupBy === 'none' ? undefined : groupFormatters[effectiveGroupBy]
  );
  const viewerItems: MediaViewerSource[] = photos.map((photo) => {
    const item =
      photo.type === 'photo' && photo.deviceId && viewerKey === `device:${photo.deviceId}`
        ? (deviceGalleryItemCacheRef.current.get(photo.deviceId) ?? photo)
        : photo;
    return item.type === 'device-photo'
      ? {
          kind: 'device-media',
          id: item.id,
          name: item.filename,
          uri: item.localUri ?? '',
          mimeType: item.mimeType,
          size: item.size ?? 0,
          createdAt: item.capturedAt ?? item.createdAt,
          modifiedAt: item.modifiedAt,
          deviceItem: item.deviceItem,
        }
      : {
          kind: 'media',
          serverId: item.serverId,
          mediaId: item.id,
        };
  });
  const photoIndexByKey = indexGalleryPhotos(photos);
  for (const local of selectedDevicePhotos) {
    const index = photoIndexByKey.get(`device:${local.id}`);
    const pair = index === undefined ? undefined : photos[index];
    if (pair?.type === 'photo') selectedItemKeys.add(`${pair.serverId}:${pair.id}`);
  }
  const selectedPhotoIndex = viewerKey ? (photoIndexByKey.get(viewerKey) ?? null) : null;
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const setSelectedPhotoIndex = useCallback((index: number | null) => {
    const photo = index === null ? undefined : photosRef.current[index];
    setViewerKey(photo ? `${photo.serverId}:${photo.id}` : null);
  }, []);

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
      toast.error(tApiErr(t, error, 'gallery.toasts.restoreAlbumFailure'));
    },
  });

  const handleToggleItemSelection = useCallback(
    (item: GalleryItem) => {
      if (isTv) return;
      const key = `${item.serverId}:${item.id}`;
      setSelectedItemMap((current) => {
        if (item.type === 'photo' && item.deviceId && current[`device:${item.deviceId}`]) {
          const next = { ...current };
          delete next[`device:${item.deviceId}`];
          return next;
        }
        const currentHasDeviceItems = Object.values(current).some((selected) => selected.type === 'device-photo');
        const currentHasServerItems = Object.values(current).some((selected) => selected.type !== 'device-photo');
        if (
          (item.type === 'device-photo' && currentHasServerItems) ||
          (item.type !== 'device-photo' && currentHasDeviceItems)
        ) {
          return { [key]: item };
        }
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
    },
    [isTv]
  );

  const handleClearSelection = () => {
    setSelectedItemMap({});
  };

  const handleUploadDeviceSelection = () => {
    if (!selectedDevicePhotos.length) return;
    const selected = selectedDevicePhotos.map((item) => item.deviceItem);
    openModal(
      <DeviceMediaUploadDestinationModal
        onSelect={(target) => {
          if (startDeviceMediaUploads(selected, target)) setSelectedItemMap({});
        }}
      />
    );
  };

  const handleSelectionActionCompleted = (serverId: string, result: GallerySelectionActionResult) => {
    const completedKeys = new Set([
      ...result.completedPhotoIds.map((photoId) => `${serverId}:${photoId}`),
      ...result.completedAlbumIds.map((albumId) => `${serverId}:${albumId}`),
    ]);

    setSelectedItemMap((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !completedKeys.has(key)))
    );
    setSelectedPhotoIndex(null);
  };

  const handleToggleIncludedGroup = (groupKey: string) => {
    const group = groups.find((item) => getGroupKey(item) === groupKey);
    if (group) toggleGroup(group);
  };

  const handleOpenAlbum = useCallback(
    (item: GalleryAlbumItem) => {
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
    },
    [isTrashMode]
  );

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
      toast.error(t('noActiveServerConnections'));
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
    .map((album) => {
      const key = `${album.serverId}:${album.id}`;
      return (
        <AlbumSearchResult
          key={key}
          $focused={focusedAlbumSearchKey === key}
          onPress={() => handleSearchAlbumSelect(album)}
          onFocus={() => setFocusedAlbumSearchKey(key)}
          onBlur={() => setFocusedAlbumSearchKey(null)}
          focusable
        >
          <Icon.Folder color={colors.primary.default} size={18} aria-hidden />
          <AlbumSearchDetails>
            <Text numberOfLines={1}>{album.name}</Text>
            <Text.Caption color={theme.colors.text.secondary} numberOfLines={1}>
              {album.path.map((pathItem) => pathItem.name).join(' / ')}
            </Text.Caption>
          </AlbumSearchDetails>
        </AlbumSearchResult>
      );
    });

  const invalidateMatches = (serverId: string, mediaIds: string[] | 'trash') => {
    const accountId = serversById.get(serverId)?.client.account?.id;
    if (!accountId) return;
    void invalidateDeviceMediaMatches(serverId, accountId, mediaIds)
      .then((ids) => publishDeviceMediaStatuses({ serverId, accountId }, ids))
      .catch(() => toast.error(t('errors.deviceMediaCheck')));
  };

  const runServerTasks = async ({
    action,
    tasks,
    messages,
    onSuccess,
  }: {
    action: PendingAction;
    tasks: {
      serverId: string;
      photoIds: string[];
      kind?: 'photo' | 'album';
      run: () => Promise<{ count: number }>;
    }[];
    messages: {
      success: (count: number, itemCounts: { photoCount: number; albumCount: number }) => string;
      failure: (count: number) => string;
      empty?: string;
    };
    onSuccess: (successful: { serverId: string; photoIds: string[] }[]) => void;
  }) => {
    if (!tasks.length) {
      return;
    }

    setPendingAction(action);

    const settled = await Promise.allSettled(tasks.map(async (task) => ({ ...task, count: (await task.run()).count })));
    const successful = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const failures = settled.flatMap((result, index) =>
      result.status === 'rejected' ? [{ task: tasks[index], reason: result.reason }] : []
    );
    const successCount = successful.reduce((total, result) => total + result.count, 0);
    const photoCount = successful.reduce((total, result) => total + (result.kind !== 'album' ? result.count : 0), 0);
    const albumCount = successful.reduce((total, result) => total + (result.kind === 'album' ? result.count : 0), 0);
    const failedServerCount = new Set(failures.map(({ task }) => task.serverId)).size;

    if (successCount > 0) {
      if (action !== 'remove-from-album') {
        for (const task of successful) {
          if (task.count && task.kind !== 'album')
            invalidateMatches(task.serverId, task.photoIds.length ? task.photoIds : 'trash');
        }
      }
      onSuccess(successful);
      toast.success(messages.success(successCount, { photoCount, albumCount }));
    } else if (failedServerCount === 0 && messages.empty) {
      toast.info(messages.empty);
    }

    if (failedServerCount > 0) {
      const serverLabels = [
        ...new Set(failures.map(({ task }) => serversById.get(task.serverId)?.label ?? task.serverId)),
      ].join(', ');
      const reason = [...new Set(failures.map(({ reason: failure }) => tApiErr(t, failure, 'genericError')))].join(
        '; '
      );
      toast.error(
        t('gallery.toasts.serverActionFailure', {
          actionFailure: messages.failure(failedServerCount),
          server: serverLabels,
          reason,
        })
      );
    }

    setPendingAction(null);
  };

  const handleSelectedPhotoAction = (action: SelectedPhotoAction, confirmed = false) => {
    if (action === 'remove-from-album') {
      if (!currentAlbum || selectedPhotos.length === 0) {
        return;
      }
      if (!canRemoveFromAlbum) {
        toast.error(t('gallery.singleGroupRequired'));
        return;
      }
    } else {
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

    const confirmation = config.confirm?.(photosForAction.length);
    if (confirmation && !confirmed) {
      openModal(
        <ConfirmModal
          title={confirmation.title}
          message={confirmation.message}
          confirmLabel={action === 'delete-permanently' ? t('remove') : t('continue')}
          destructive={action === 'delete-permanently'}
          onConfirm={async () => {
            await handleSelectedPhotoAction(action, true);
          }}
        />
      );
      return;
    }

    return runServerTasks({
      action,
      tasks: selectedPhotoGroups.flatMap(({ server }) => {
        const photoIds = photoIdsByServer.get(server.id) ?? [];
        return photoIds.length ? [{ serverId: server.id, photoIds, run: () => config.run(server, photoIds) }] : [];
      }),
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

  const handleAllTrashAction = (action: AllTrashAction, confirmed = false) => {
    const config = allTrashActions[action];
    const groupsForAction = action === 'restore-all' ? includedWritableGroups : includedAdminGroups;

    if (config.confirm && !confirmed) {
      openModal(
        <ConfirmModal
          title={config.confirm.title}
          message={config.confirm.message}
          confirmLabel={t('remove')}
          destructive
          onConfirm={async () => {
            await handleAllTrashAction(action, true);
          }}
        />
      );
      return;
    }

    return runServerTasks({
      action,
      tasks: scopedServers.flatMap((server) => {
        const groupIds = groupsForAction.filter((group) => group.serverId === server.id).map((group) => group.id);
        if (!groupIds.length) {
          return [];
        }

        const photoTask = {
          serverId: server.id,
          photoIds: [],
          kind: 'photo' as const,
          run: () => config.run(server, groupIds),
        };

        return action === 'delete-all'
          ? [
              photoTask,
              {
                serverId: server.id,
                photoIds: [],
                kind: 'album' as const,
                run: () => server.client.album.removeAllTrashed({ groupIds }),
              },
            ]
          : [photoTask];
      }),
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
    if (selectedItems.length > 0 && (!selectedServer || !selectedGroup || !canEditSelection)) {
      toast.error(t('errors.galleryCreateAlbumDifferentGroup'));
      return;
    }

    const candidateServers =
      selectedItems.length > 0 && selectedServer ? [selectedServer] : currentAlbum ? scopedServers : galleryServers;

    if (!candidateServers.length) {
      toast.error(t('noActiveServerConnections'));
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
          selectedAlbums={selectedAlbums}
          onCreated={(result) => {
            if (selectedServer) {
              handleSelectionActionCompleted(selectedServer.id, result);
            } else {
              refreshGalleryQueries();
            }
          }}
        />
      );
  };

  const handleOpenAddToAlbumModal = () => {
    if (!selectedItems.length) {
      return;
    }

    if (!selectedServer || !selectedGroup || !canEditSelection) {
      toast.error(t('errors.galleryAddToAlbumDifferentGroup'));
      return;
    }

    openModal(
      <GalleryAddToAlbumModal
        server={selectedServer}
        groupId={selectedGroup.id}
        groupName={selectedGroup.name}
        selectedPhotos={selectedPhotos}
        selectedAlbums={selectedAlbums}
        onAdded={(result) => handleSelectionActionCompleted(selectedServer.id, result)}
      />
    );
  };

  const handleTrashSelected = () => {
    if (!selectedItems.length) {
      return;
    }

    if (!selectedAlbums.length) {
      void handleSelectedPhotoAction('trash');
      return;
    }

    if (!selectedServer || !selectedGroup || !canTrashSelection) {
      toast.error(t('gallery.singleGroupRequired'));
      return;
    }

    openModal(
      <GalleryTrashSelectionModal
        server={selectedServer}
        groupId={selectedGroup.id}
        groupName={selectedGroup.name}
        selectedPhotos={selectedPhotos}
        selectedAlbums={selectedAlbums}
        onCompleted={(result) => {
          invalidateMatches(selectedServer.id, result.completedPhotoIds);
          handleSelectionActionCompleted(selectedServer.id, result);
        }}
      />
    );
  };

  const requestMore = () => {
    if (galleryPending || galleryLoadingMore || !mixedFeed.hasMore || deviceInterrupted) return;
    if (showDeviceItems) setMixedWindow(nextWindow(galleryItems.length));
    if (!showDeviceItems || serverPaused) loadMore();
  };

  // Android can throttle the last scroll sample. Use the unthrottled end
  // events for both the tile window and the next page threshold.
  const androidGrid = showDeviceItems && Platform.OS === 'android';
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    galleryScrollMetricsRef.current = {
      contentHeight: contentSize.height,
      offsetY: contentOffset.y,
      viewportHeight: layoutMeasurement.height,
    };
    galleryGridRef.current?.updateViewport();
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    if (
      distanceFromBottom <= LOAD_MORE_THRESHOLD_PX &&
      !serverPaused &&
      (!showDeviceItems || windowFull || (paused && galleryItems.length > mixedWindow.start))
    ) {
      requestMore();
    }
  };

  const handleScrollLayout = (event: NativeSyntheticEvent<{ layout: { height: number } }>) => {
    galleryScrollMetricsRef.current.viewportHeight = event.nativeEvent.layout.height;
    galleryGridRef.current?.updateViewport();
  };

  const handleScrollContentSizeChange = (_contentWidth: number, contentHeight: number) => {
    const metrics = galleryScrollMetricsRef.current;
    metrics.contentHeight = contentHeight;
    const maxOffset = Math.max(0, contentHeight - metrics.viewportHeight);
    if (metrics.pendingAnchorFeed !== undefined) {
      const current = androidGrid && metrics.pendingAnchorFeed === feedKey;
      if (current && metrics.offsetY > maxOffset + 0.5) return;
      metrics.pendingAnchorFeed = undefined;
      if (current) {
        galleryScrollViewRef.current?.scrollTo({ y: metrics.offsetY, animated: false });
        return;
      }
    }
    // Android clamps the scroll position when a merge shortens the feed.
    // Its corresponding scroll event can fall inside the throttle interval.
    if (androidGrid && metrics.offsetY > maxOffset) {
      metrics.offsetY = maxOffset;
      metrics.beforeScrollY = undefined;
      galleryGridRef.current?.updateViewport();
    }
  };

  const handleScrollToOffset = (offsetY: number) => {
    // A scroll command against the previous page's bounds would be clamped.
    // A new native scroll replaces these metrics and cancels the pending move.
    const metrics = galleryScrollMetricsRef.current;
    metrics.pendingAnchorFeed = undefined;
    if (androidGrid && offsetY > metrics.contentHeight - metrics.viewportHeight + 0.5) {
      metrics.pendingAnchorFeed = feedKey;
      return;
    }
    galleryScrollViewRef.current?.scrollTo({ y: offsetY, animated: false });
  };

  const handleUploadButtonPress = () => {
    if (getGalleryUploadEntry(Platform.OS, selectedDevicePhotos.length) === 'device-selection') {
      handleUploadDeviceSelection();
      return;
    }
    if (!servers.length) {
      toast.error(t('noActiveServerConnections'));
      return;
    }

    openModal(
      <UploadPickerModal
        kind="gallery"
        initialServerId={currentAlbum?.serverId}
        initialGroupId={currentAlbum?.groupId}
        initialAlbumId={currentAlbum?.id}
      />
    );
  };

  const handleShowDeviceMediaChange = (show: boolean) => {
    setSelectedPhotoIndex(null);
    if (!show) {
      setShowDeviceMedia(false);
      return;
    }
    if (deviceMedia.capability === 'available' && deviceMedia.permission && !deviceMedia.permission.granted) {
      openModal(
        <DeviceMediaPermissionModal
          onOpenSettings={() => {
            awaitingPermissionSettingsRef.current = true;
            void Linking.openSettings().catch((error) => {
              awaitingPermissionSettingsRef.current = false;
              console.error('Failed to open device settings', error);
            });
          }}
        />
      );
      return;
    }
    setShowDeviceMedia(true);
    if (viewMode === 'albums-only') setViewMode('photos-only');
  };

  const selectionControls = isSelectionMode ? (
    <>
      <Button variant="tertiary" onPress={handleClearSelection} accessibilityLabel={t('clearSelection')}>
        <Icon.X size={18} aria-hidden />
      </Button>
      <Text.S color={theme.colors.text.secondary}>{t('gallery.selectionCount', { itemCount: selectionCount })}</Text.S>

      {selectedDevicePhotos.length > 0 ? null : isTrashMode ? (
        <>
          <Button
            variant="tertiary"
            onPress={() => void handleSelectedPhotoAction('restore')}
            loading={pendingAction === 'restore'}
            disabled={!canEditSelection || actionPending}
          >
            <Icon.Check
              size={18}
              color={!canEditSelection || actionPending ? colors.text.disabled : undefined}
              aria-hidden
            />
            {t('gallery.actions.restoreSelected')}
          </Button>
          <Button
            variant="destructive"
            onPress={() => void handleSelectedPhotoAction('delete-permanently')}
            loading={pendingAction === 'delete-permanently'}
            disabled={!canAdminSelection || actionPending}
          >
            <Icon.Trash
              size={18}
              color={!canAdminSelection || actionPending ? colors.text.disabled : undefined}
              aria-hidden
            />
            {t('deletePermanently')}
          </Button>
        </>
      ) : (
        <>
          <Button
            variant="tertiary"
            onPress={handleOpenAddToAlbumModal}
            disabled={!selectedGroup || !canEditSelection || actionPending}
          >
            <Icon.Folder
              size={18}
              color={!selectedGroup || !canEditSelection || actionPending ? colors.text.disabled : undefined}
              aria-hidden
            />
            {t('addToAlbum')}
          </Button>
          {currentAlbum && selectedPhotos.length > 0 ? (
            <Button
              variant="tertiary"
              onPress={() => void handleSelectedPhotoAction('remove-from-album')}
              disabled={!canRemoveFromAlbum || actionPending}
            >
              <Icon.FolderInput
                size={18}
                color={!canRemoveFromAlbum || actionPending ? colors.text.disabled : undefined}
                aria-hidden
              />
              {t('removeFromAlbum')}
            </Button>
          ) : null}
          <Button variant="destructive" onPress={handleTrashSelected} disabled={!canTrashSelection || actionPending}>
            <Icon.Trash
              size={18}
              color={!canTrashSelection || actionPending ? colors.text.disabled : undefined}
              aria-hidden
            />
            {t('trash')}
          </Button>
        </>
      )}
      {!isTrashMode && selectedDevicePhotos.length === 0 && (!selectedGroup || !canEditSelection) ? (
        <Text.S color={theme.colors.text.secondary}>{t('gallery.singleGroupRequired')}</Text.S>
      ) : null}
    </>
  ) : null;

  const header = (refreshButton: ReactNode) => (
    <GalleryBrowserHeader
      refreshButton={refreshButton}
      isTrashMode={isTrashMode}
      readOnly={isTv}
      title={isTrashMode ? t('trash') : currentAlbum ? currentAlbum.name : t('navigation.gallery')}
      breadcrumbItems={albumBreadcrumbItems}
      showBreadcrumb={!isTrashMode && !isSelectionMode}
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
      onViewModeChange={(mode) => {
        setViewMode(mode);
        if (mode === 'albums-only') {
          setShowDeviceMedia(false);
        }
      }}
      groupByOptions={groupByOptions}
      groupBy={effectiveGroupBy}
      onGroupByChange={setGroupBy}
      groupFilter={{
        options: groupFilterOptions,
        includedKeys: includedGroupKeys,
        includeLabel: t('includedGroups'),
        emptyLabel: t('noGroupsAvailable'),
        onToggleIncluded: handleToggleIncludedGroup,
      }}
      canUpload={!isTv && servers.length > 0}
      canCreateAlbum={!isTv && canCreateAlbum && (!isSelectionMode || (Boolean(selectedGroup) && canEditSelection))}
      canDeleteAlbum={!isTv && canEditAlbum}
      canEditAlbum={!isTv && canEditAlbum}
      canRestoreAll={!isTv && includedWritableGroups.length > 0}
      canDeleteAll={!isTv && includedAdminGroups.length > 0}
      showAllTrashActions={!isSelectionMode}
      showDeviceMediaToggle={!isTv && Platform.OS !== 'web' && !isTrashMode && !currentAlbum}
      showDeviceMedia={showDeviceMedia}
      onShowDeviceMediaChange={handleShowDeviceMediaChange}
      selectionControls={selectionControls}
      pendingAction={pendingAction}
      serverCount={isTrashMode ? scopedServers.length : galleryServers.length}
      isUploading={hasActiveFileUploads || hasActiveDeviceMediaUploads}
      uploadLabel={
        Platform.OS !== 'web' && selectedDevicePhotos.length > 0
          ? t('deviceMedia.upload.actions.uploadSelected')
          : t('upload')
      }
      onCreateAlbum={handleOpenCreateAlbumModal}
      onDeleteAlbum={handleOpenDeleteAlbumModal}
      onRenameAlbum={() => handleOpenManageAlbumModal('rename')}
      onMoveAlbum={() => handleOpenManageAlbumModal('move')}
      onUpload={handleUploadButtonPress}
      onRestoreAll={() => void handleAllTrashAction('restore-all')}
      onDeleteAll={() => void handleAllTrashAction('delete-all')}
      serverErrors={serverErrors}
    />
  );

  return (
    <BaseLayout
      onScroll={handleScroll}
      onScrollEndDrag={androidGrid ? handleScroll : undefined}
      onMomentumScrollEnd={androidGrid ? handleScroll : undefined}
      onLayout={handleScrollLayout}
      onContentSizeChange={handleScrollContentSizeChange}
      scrollEventThrottle={32}
      removeClippedSubviews={Platform.OS !== 'web'}
      refreshing={listState === 'refreshing'}
      refresh={
        isTrashMode
          ? { page: 'trash' }
          : { page: 'gallery', refreshDeviceMedia: showDeviceItems ? deviceMedia.refresh : undefined }
      }
      header={header}
      scrollerRef={galleryScrollViewRef}
      noMaxWidth
    >
      {showDeviceItems && !devicePending ? (
        <DeviceMediaControls>
          {deviceMedia.capability === 'expo-go' ? (
            <>
              <Text.H3>{t('deviceMedia.expoGo.title')}</Text.H3>
              <Text.S color={theme.colors.text.secondary}>{t('deviceMedia.expoGo.description')}</Text.S>
            </>
          ) : deviceMedia.capability === 'unsupported' ? (
            <DeviceMediaMessage>{t('deviceMedia.unsupported')}</DeviceMediaMessage>
          ) : deviceMediaPermissionMode === 'request' || deviceMediaPermissionMode === 'settings' ? (
            <>
              <Text.H3>{t('deviceMedia.permission.title')}</Text.H3>
              <DeviceMediaMessage>
                {deviceMediaPermissionMode === 'request'
                  ? t('deviceMedia.permission.description')
                  : t('deviceMedia.permission.denied')}
              </DeviceMediaMessage>
              <DeviceMediaRow>
                {!deviceMediaServer ? <DeviceMediaMessage>{t('deviceMedia.noServer')}</DeviceMediaMessage> : null}
                <Button
                  onPress={
                    deviceMediaPermissionMode === 'request'
                      ? () => void deviceMedia.requestPermission()
                      : () => void Linking.openSettings()
                  }
                  loading={deviceMedia.loading}
                >
                  {deviceMediaPermissionMode === 'request'
                    ? t('deviceMedia.permission.allow')
                    : t('deviceMedia.openSettings')}
                </Button>
                {deviceMediaPermissionMode === 'settings' ? (
                  <Button variant="secondary" onPress={() => void deviceMedia.refresh()} loading={deviceMedia.loading}>
                    {t('deviceMedia.refresh')}
                  </Button>
                ) : null}
              </DeviceMediaRow>
            </>
          ) : (
            <>
              {deviceMediaPermissionMode === 'limited' ? (
                <DeviceMediaRow>
                  <DeviceMediaMessage>{t('deviceMedia.permission.limited')}</DeviceMediaMessage>
                  <Button
                    variant="secondary"
                    onPress={() => void deviceMedia.changeLimitedSelection()}
                    loading={deviceMedia.loading}
                  >
                    {t('deviceMedia.permission.manage')}
                  </Button>
                </DeviceMediaRow>
              ) : null}

              {/* Let the account label measure its full height as the grid below it grows. */}
              <Text.S color={theme.colors.text.secondary}>
                {deviceMediaServer?.client.account
                  ? t('deviceMedia.checkTarget', {
                      server: deviceMediaServer.label,
                      account: deviceMediaServer.client.account.email,
                    })
                  : t('deviceMedia.noServer')}
              </Text.S>
              {deviceTargets.length > 1 ? (
                <Select
                  label={t('deviceMedia.server')}
                  closeLabel={t('close')}
                  options={deviceTargets.map((server) => ({ label: server.label, value: server.id }))}
                  value={deviceMediaServer?.id ?? ''}
                  onValueChange={setDeviceMediaServerId}
                />
              ) : null}

              <DeviceMediaRow>
                <Button variant="secondary" onPress={() => void deviceMedia.refresh()} loading={deviceMedia.loading}>
                  {t('deviceMedia.refresh')}
                </Button>
              </DeviceMediaRow>

              {!deviceMedia.items.length && !deviceMedia.loading && !deviceMedia.error ? (
                <EmptyState description={t('deviceMedia.noAssets')} />
              ) : null}
            </>
          )}
          {deviceMedia.error && deviceMedia.error !== 'check' ? (
            <Text.S color={theme.colors.error.default}>
              {t(deviceMedia.error === 'load' ? 'errors.deviceMediaLoad' : 'errors.deviceMediaPermission')}
            </Text.S>
          ) : null}
        </DeviceMediaControls>
      ) : null}

      {listState === 'loading' ? (
        <LoadingState label={t(devicePending ? 'deviceMedia.loading' : 'gallery.loading')} />
      ) : listState === 'empty' ? (
        <EmptyState
          description={
            isTrashMode
              ? t('gallery.empty.trash')
              : currentAlbum
                ? t('gallery.empty.album')
                : t('gallery.empty.library')
          }
          action={
            !isTrashMode ? (
              <Button
                onPress={currentAlbum || Platform.OS !== 'web' ? handleOpenCreateAlbumModal : handleUploadButtonPress}
                disabled={galleryServers.length === 0}
                style={{ alignSelf: 'flex-start' }}
              >
                <Icon.Plus size={18} />
                <Text.S>
                  {currentAlbum
                    ? t('gallery.actions.newSubalbum')
                    : Platform.OS === 'web'
                      ? t('upload')
                      : t('gallery.actions.newAlbum')}
                </Text.S>
              </Button>
            ) : undefined
          }
        />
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
                <Icon.Folder color={colors.primary.default} size={24} aria-hidden />
                <TrashAlbumDetails>
                  <Text.M numberOfLines={1}>{album.name}</Text.M>
                  <Text.Caption color={theme.colors.text.secondary} numberOfLines={1}>
                    {[album.groupName, server?.label].filter(Boolean).join(' / ')}
                  </Text.Caption>
                </TrashAlbumDetails>
                <Button
                  variant="secondary"
                  onPress={() => handleRestoreAlbum(album)}
                  loading={isRestoring}
                  disabled={isRestoringAlbum || !server || !group || !canEditGroup(group)}
                >
                  <Icon.Check size={16} aria-hidden />
                  {t('gallery.actions.restoreAlbum')}
                </Button>
              </TrashAlbumCard>
            );
          })}
        </TrashAlbumList>
      ) : null}

      <GalleryGrid
        ref={galleryGridRef}
        virtualize={showDeviceItems}
        onFillViewport={
          androidGrid && isFocused && mixedFeed.hasMore && !deviceInterrupted && (!paused || galleryLoadingMore)
            ? () => {
                if (windowFull) requestMore();
              }
            : undefined
        }
        onVisibleDeviceIds={deviceMedia.onVisibleDeviceIds}
        galleryGroups={galleryGroups}
        columnCount={columnCount}
        isSelectionMode={isSelectionMode}
        selectedItemKeys={selectedItemKeys}
        scrollViewRef={galleryScrollViewRef}
        scrollMetricsRef={galleryScrollMetricsRef}
        onOpenAlbum={handleOpenAlbum}
        onSelectPhoto={setViewerKey}
        onToggleItemSelection={handleToggleItemSelection}
        onScrollToOffset={handleScrollToOffset}
        onItemFocus={setLastFocusedItemKey}
        preferredItemKey={selectedPhotoIndex === null ? lastFocusedItemKey : null}
      />

      {!galleryPending && mixedFeed.hasMore && !galleryLoadingMore ? (
        deviceInterrupted || paused ? (
          <Button variant="secondary" onPress={deviceInterrupted ? deviceMedia.refresh : requestMore}>
            {t(deviceInterrupted ? 'retry' : 'gallery.loadMore')}
          </Button>
        ) : (
          <Text center color={theme.colors.text.secondary}>
            {t('gallery.scrollToLoadMore')}
          </Text>
        )
      ) : null}
      {showDeviceItems && deviceMedia.error === 'check' ? (
        <Text.S color={theme.colors.error.default}>{t('errors.deviceMediaCheck')}</Text.S>
      ) : null}
      {listState === 'loadingMore' ? (
        <Text center color={theme.colors.text.secondary}>
          {t('gallery.loadingMore')}
        </Text>
      ) : null}

      {selectedPhotoIndex !== null ? (
        <MediaViewer
          presentation="modal"
          items={viewerItems}
          index={selectedPhotoIndex}
          onClose={() => setSelectedPhotoIndex(null)}
          onIndexChange={setSelectedPhotoIndex}
        />
      ) : null}
    </BaseLayout>
  );
});
