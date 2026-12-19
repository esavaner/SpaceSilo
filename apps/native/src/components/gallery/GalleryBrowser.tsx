import { WrappingRow, CompactStack, TitleDetails } from '../layout';
import { formatSelectionCount, invalidateGalleryQueries } from '@/utils/gallery-actions';
import { BaseLayout } from '@/components/base-layout';
import { galleryColumnCount, hydrateGalleryItem } from './gallery-items';
import { GalleryScrubber, type GalleryScrubberHandle } from './GalleryScrubber';
import {
  cameraRollPositions,
  galleryChecks,
  galleryDemand,
  galleryTimeline,
  viewerWindow,
  type GalleryDemand,
  type GalleryTimeline,
} from '@/utils/gallery-timeline';
import { useDownload } from '@/hooks/useDownload';
import { galleryArchive } from '@/utils/gallery-archive';
import { CaptureDateModal } from './CaptureDateEditor';
import { AlbumTrail, GalleryOptions } from './GalleryBrowserHeader';
import { gallerySelection, gallerySources } from './gallery-sources';
import { GallerySelectionReview, GallerySourceBar } from './GallerySources';
import { MenuAction, PageOptionsDropdown } from '../dropdowns/PageOptions.dropdown';
import { UploadDropdown } from '../dropdowns/Upload.dropdown';
import { SearchResults } from '../search';
import { ServerErrors } from '../ServerErrors';
import { GalleryTransferModal } from './GalleryTransferModal';
import { ShareLinkModal } from '../modals/ShareLink.modal';
import {
  GalleryGrid,
  type GalleryAlbumItem,
  type GalleryDevicePhotoItem,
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
import { PermissionNotice } from '@/components/PermissionNotice';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useStartupLoader } from '@/providers/StartupProvider';
import type { DeviceMediaSyncProfile } from '@/utils/device-media-sync-state';
import { toast } from '@repo/shared/native/toast';
import { galleryDateFormatter, type GroupBy } from '@/utils/dates';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { useAlbumSearch, type AlbumSearchItem } from '@/hooks/useAlbumSearch';
import { useGalleryFeed } from '@/hooks/useGalleryFeed';
import { getListState, idsByServer, mergeServerErrors } from '@/utils/list-state';
import { useDeviceMediaGallery, useGalleryPairReservations } from '@/hooks/useDeviceMediaGallery';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { invalidateDeviceMediaMatches } from '@/lib/device-media-store';
import { ClientStatus } from '@/api/_client';
import { getDeviceMediaSourceId, type DeviceMediaItem } from '@/lib/device-media-library';
import { isDeviceMediaUploadTerminal } from '@/utils/device-media-upload-state';
import { getDeviceMediaGalleryBadgeStatus, type DeviceMediaGalleryBadgeStatus } from '@/utils/device-media-status';
import { canEditGroup, getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { LocalMessageError, tApiErr } from '@/i18n/translate';
import { GALLERY_PAGE_SIZE, getFileMimeType, type GalleryViewMode } from '@repo/shared/common';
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
import { useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  type ScrollViewInstance,
  useWindowDimensions,
} from 'react-native';
import styled from 'styled-components/native';
import { type MediaViewerSource } from '@/components/media/MediaViewer.types';
import { useIsFocused } from 'expo-router';
import { MediaViewer } from '@/components/media/MediaViewer';
import { useFileUpload } from '@/providers/FileUploadProvider';
import {
  galleryItemKey,
  galleryTileKey,
  groupGalleryItems,
  indexGalleryPhotos,
  mergeGalleryPairs,
  mergeGalleryFeedSources,
  nextGalleryPage,
} from '@/utils/gallery-feed-merge';

const AlbumHeader = styled.View`
  min-height: ${theme.spacing[1200]};
  justify-content: center;
`;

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

const DeviceMediaMessage = styled(Text.S)`
  flex: 1;
  color: ${theme.colors.text.secondary};
`;

type AlbumPathEntry = {
  id: string;
  name: string;
  serverId: string;
  label: string;
  groupId: string;
};

type SelectedPhotoAction = 'trash' | 'remove-from-album';

type PendingAction = SelectedPhotoAction | 'capture-date' | null;

type LabelledOption<T extends string> = {
  label: string;
  value: T;
};

const LOAD_MORE_THRESHOLD_PX = 720;
const VIEWER_PREFETCH_DISTANCE = 5;
// A 60-tile window can need two Camera Roll pages and one server page.
const nextWindow = (start = 0) => ({ start, target: start + GALLERY_PAGE_SIZE, remaining: 3, serverPages: 0 });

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

export function GalleryBrowser() {
  // Keep runtime progress updates out of the photo tree. Only album mappings need the profile.
  const { profile } = useDeviceMediaSync();
  return <GalleryContent syncProfile={profile} />;
}

type GalleryContentProps = { syncProfile: DeviceMediaSyncProfile };

const GalleryContent = memo(function GalleryContent({ syncProfile }: GalleryContentProps) {
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { servers, filteredServers, defaultDestination, allServers } = useServerContext();
  const isFocused = useIsFocused();
  // Keep an inactive tab's tree stable so visibility toggles cannot remount and reload its thumbnails.
  const focusedServersRef = useRef(filteredServers);
  if (isFocused) focusedServersRef.current = filteredServers;
  const galleryServers = focusedServersRef.current;
  const { openModal } = useModal();
  const download = useDownload();
  useEffect(() => download.cancel, [download.cancel]);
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
    errors: albumSearchErrors,
    setQuery: searchAlbums,
  } = useAlbumSearch({
    enabled: isFocused,
    serverScope: galleryServers,
  });
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const galleryScrollViewRef = useRef<ScrollViewInstance>(null);
  const galleryGridRef = useRef<GalleryGridHandle>(null);
  const scrubberRef = useRef<GalleryScrubberHandle>(null);
  const scrubbing = useRef(false);
  const galleryScrollMetricsRef = useRef<GalleryScrollMetrics & { pendingAnchorFeed?: string }>({
    contentHeight: 0,
    offsetY: 0,
    viewportHeight: 0,
  });
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const [mixedWindow, setMixedWindow] = useState(() => nextWindow());
  const [demand, setDemand] = useState<GalleryDemand & { scope: string }>();
  const [touch, setTouch] = useState<{
    scope: string;
    items: GalleryItem[];
    first?: DeviceMediaItem;
    timeline?: GalleryTimeline;
  }>();
  const scrolling = useRef(false);
  const [viewMode, setViewMode] = useState<GalleryViewMode>('photos-and-albums');
  const [albumPath, setAlbumPath] = useState<AlbumPathEntry[]>([]);
  const [viewerKey, setViewerKey] = useState<string | null>(null);
  const [selectedItemMap, setSelectedItemMap] = useState<Record<string, GalleryItem>>({});
  // Android can deliver focus events after a second server has reordered the grid.
  // Feeding each event back into hasTVPreferredFocus makes the two tiles fight for focus.
  const lastFocusedItemKey = useRef<string | null>(null);
  const [preferredItemKey, setPreferredItemKey] = useState<string | null | undefined>(null);
  const rememberFocus = useCallback((key: string) => {
    lastFocusedItemKey.current = key;
    setPreferredItemKey(undefined);
  }, []);
  const [focusedAlbumSearchKey, setFocusedAlbumSearchKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [showDeviceMedia, setShowDeviceMedia] = useState(Platform.OS !== 'web' && !Platform.isTV);
  const [deviceMediaServerId, setDeviceMediaServerId] = useState<string>();
  const isTv = Platform.isTV;
  const { groups, loadedGroupServers, groupErrors, isGroupsFetching, isGroupIncluded, handleToggleIncludedGroup } =
    useGroupList({
      enabled: isFocused,
      serverScope: galleryServers,
    });

  const currentAlbum = albumPath.length === 0 ? null : albumPath[albumPath.length - 1];
  const deviceTargets = [
    ...galleryServers,
    ...allServers.filter(
      ({ hidden, client }) =>
        !hidden && !client.serverDisabled && client.status === ClientStatus.ERROR && client.account?.id
    ),
  ];
  const deviceMediaServer =
    deviceTargets.find((server) => server.id === deviceMediaServerId) ??
    deviceTargets.find((server) => server.id === defaultDestination?.id) ??
    deviceTargets[0];
  const formatGroup = useMemo(() => galleryDateFormatter(groupBy, i18n.language), [groupBy, i18n.language]);
  const formatPhotoCount = (count: number) => t('count.photo', { count });
  const formatServerCount = (count: number) => t('count.server', { count });
  const groupByOptions: LabelledOption<GroupBy>[] = [
    { label: t('gallery.groupBy.day'), value: 'day' },
    { label: t('gallery.groupBy.week'), value: 'week' },
    { label: t('gallery.groupBy.month'), value: 'month' },
    { label: t('gallery.groupBy.year'), value: 'year' },
    { label: t('gallery.groupBy.none'), value: 'none' },
  ];
  const galleryViewModeOptions: LabelledOption<GalleryViewMode>[] = [
    { label: t('gallery.view.all'), value: 'photos-and-albums' },
    { label: t('gallery.view.photos'), value: 'photos-only' },
    { label: t('gallery.view.albums'), value: 'albums-only' },
    { label: t('gallery.view.loose'), value: 'photos-not-in-albums-only' },
  ];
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
      success: (count) => t('gallery.trashed', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('gallery.trashFailed', { serverCount: formatServerCount(count) }),
    },
    'remove-from-album': {
      run: async (server, photoIds) => {
        if (!currentAlbum) {
          throw new LocalMessageError('connections.empty');
        }
        await server.client.album.removePhotos(currentAlbum.id, { photoIds });
        return { count: photoIds.length };
      },
      success: (count) => t('albums.removed', { photoCount: formatPhotoCount(count) }),
      failure: (count) => t('albums.removeFailed', { serverCount: formatServerCount(count) }),
      confirm: (count) => ({
        title: t('albums.remove'),
        message: t('albums.confirmRemove', {
          photoCount: formatPhotoCount(count),
          albumName: currentAlbum?.name ?? '',
        }),
      }),
    },
  };
  const scopedServers = useMemo(
    () => (currentAlbum ? galleryServers.filter((server) => server.id === currentAlbum.serverId) : galleryServers),
    [currentAlbum, galleryServers]
  );
  const visibleServerIds = JSON.stringify(galleryServers.map((server) => [server.id, server.client.account?.id]));
  const columnCount = galleryColumnCount(width);
  const serversById = new Map(servers.map((server) => [server.id, server]));
  const excludedGroupIdsByServer = idsByServer(groups.filter((group) => !isGroupIncluded(group)));
  const excludedGroupFilterKey = JSON.stringify([...excludedGroupIdsByServer.entries()]);
  const showCameraRoll =
    !isTv && showDeviceMedia && !currentAlbum && viewMode !== 'albums-only' && Platform.OS !== 'web';
  const windowScope = JSON.stringify([
    visibleServerIds,
    currentAlbum?.id,
    viewMode,
    excludedGroupFilterKey,
    showCameraRoll,
    deviceMediaServer?.id,
  ]);
  const activeDemand = demand?.scope === windowScope ? demand : undefined;
  const deviceMedia = useDeviceMediaGallery({
    enabled: isFocused && showCameraRoll,
    server: deviceMediaServer,
    wanted: activeDemand?.device,
    checks: activeDemand?.checks,
  });
  const showDeviceItems = showCameraRoll && deviceMedia.permission?.granted !== false;
  useEffect(() => {
    if (currentAlbum) {
      setShowDeviceMedia(false);
    }
  }, [currentAlbum?.id]);

  useEffect(() => {
    if (currentAlbum && scopedServers.length === 0) {
      setAlbumPath([]);
    }
  }, [currentAlbum, scopedServers.length]);

  useEffect(() => {
    // Connecting another server must not drop a selection made before login finished.
    setSelectedItemMap((current) =>
      Object.fromEntries(Object.entries(current).filter(([, item]) => showDeviceItems && item.type === 'device-photo'))
    );
    setViewerKey((key) => (key?.startsWith('device:') ? key : null));
  }, [currentAlbum?.id, viewMode, excludedGroupFilterKey, visibleServerIds, showDeviceItems]);

  const {
    feedKey,
    positions,
    indexed,
    boundary,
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
    mixed: showDeviceItems,
    indexed: !isTv,
    wanted: activeDemand?.servers,
    servers: scopedServers,
    getRequest: (server) => ({
      viewMode,
      includeMainSizes: showDeviceItems && server.id === deviceMediaServer?.id ? true : undefined,
      parentAlbumId: currentAlbum?.id,
      excludedGroupIds: excludedGroupIdsByServer.get(server.id),
    }),
  });

  const accessibleGroups = new Set(groups.map(getGroupKey));
  const hasAccess = (item: { serverId: string; groupId: string }) =>
    !excludedGroupIdsByServer.get(item.serverId)?.includes(item.groupId) &&
    (!loadedGroupServers.has(item.serverId) || accessibleGroups.has(getGroupKey(item)));
  // Auth headers are attached at render time so thumbnails keep working after a token rotation.
  const serverGalleryItems = feedItems.flatMap((item) => {
    if (!hasAccess(item)) return [];
    const server = serversById.get(item.serverId);
    const hydrated = server ? hydrateGalleryItem(item, server) : [];
    if (item.type !== 'album' || item.serverId !== syncProfile.serverId) {
      return hydrated;
    }
    return hydrated.map((galleryItem) =>
      galleryItem.type === 'album' && syncProfile.mappings.some((mapping) => mapping.targetAlbumId === galleryItem.id)
        ? { ...galleryItem, syncMapped: true }
        : galleryItem
    );
  });
  const deviceGalleryItemCacheRef = useRef(new Map<string, GalleryDevicePhotoItem>());
  useEffect(() => {
    const retained = new Set(deviceMedia.items.map((item) => item.id));
    for (const id of deviceGalleryItemCacheRef.current.keys()) {
      if (!retained.has(id)) deviceGalleryItemCacheRef.current.delete(id);
    }
  }, [deviceMedia.items]);
  const deviceOrigin = t('phone.origin');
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
        const status = item.unsupported
          ? 'unsupported'
          : (deviceMedia.statuses[item.id] ?? (item.availability === 'available' ? 'unchecked' : 'unavailable'));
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
              queued.changeVersion === part.changeVersion &&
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
  const devicePending =
    showDeviceItems &&
    deviceMedia.loading &&
    !deviceMedia.items.length &&
    (!deviceMedia.permission || deviceMedia.permission.granted);
  const localIndex = showDeviceItems ? deviceMedia.timeline : undefined;
  const accessKey = JSON.stringify([[...accessibleGroups], [...loadedGroupServers], excludedGroupFilterKey]);
  const usePositions = indexed || !!localIndex || (showDeviceItems && !hasMorePhotos && !deviceMedia.hasMore);
  const remoteIndex = useMemo(
    () => (usePositions ? positions?.filter(hasAccess) : undefined),
    [usePositions, positions, accessKey]
  );
  const targetId = deviceMediaServer?.id ?? '';
  const matches = new Map<string, string>();
  // Only a current, visible destination can turn a local tile into a group action target.
  const moves = Object.entries(deviceMedia.moves);
  let pairIds = deviceMedia.mediaIds;
  if (moves.length) {
    pairIds = { ...pairIds };
    const destinations = new Map(
      serverGalleryItems
        .filter((item) => item.type === 'photo' && item.serverId === targetId)
        .map((item) => [item.id, item])
    );
    const indexedGroups = new Map(
      remoteIndex
        ?.filter((row) => row.serverId === targetId && row.type === 'photo')
        .map((row) => [row.id, row.groupId])
    );
    for (const [id, move] of moves) {
      if (!move) continue;
      const photo = destinations.get(move.mediaId);
      if (photo && !photo.incomplete && photo.groupId === move.groupId && photo.contentVersion === move.contentVersion)
        pairIds[id] = photo.id;
      // Fetch an unloaded destination at the local position, without granting actions yet.
      if (!photo && indexedGroups.get(move.mediaId) === move.groupId) matches.set(id, move.mediaId);
    }
  }
  const reservations = useGalleryPairReservations(
    { ...deviceMedia, mediaIds: pairIds },
    deviceMediaServer,
    showDeviceItems && isFocused ? serverGalleryItems : [],
    groups.find(
      (group) =>
        group.serverId === deviceMediaServer?.id &&
        group.personal &&
        group.ownerId === deviceMediaServer?.client.account?.id
    )?.id,
    showDeviceItems && isFocused ? remoteIndex : undefined
  );
  const localPositions = useMemo(
    () => (!showDeviceItems ? [] : (localIndex ?? cameraRollPositions(deviceMedia.items))),
    [showDeviceItems, localIndex, localIndex ? undefined : deviceMedia.items]
  );
  if (remoteIndex && showDeviceItems && (reservations.offPage?.size || Object.keys(pairIds).length)) {
    // Keep the key stable as verified off-page pairs become visible.
    for (const item of localPositions) {
      const mediaId = pairIds[item.id] ?? reservations.offPage?.get(item.assetId);
      if (mediaId) matches.set(item.id, mediaId);
    }
  }
  const matchKey = JSON.stringify([[...matches], [...(reservations.reserved ?? [])]]);
  const timeline = useMemo(
    () =>
      remoteIndex &&
      galleryTimeline(remoteIndex, localPositions, targetId, matches, formatGroup, reservations.reserved),
    [remoteIndex, localPositions, targetId, matchKey, formatGroup]
  );
  // Cursor-only fallback and the head still need to resolve ambiguous server
  // rows whose local candidates are just outside the viewport.
  useEffect(() => {
    if (timeline || !reservations.checks) return;
    const checks = [...galleryChecks(reservations.checks).keys()];
    if (JSON.stringify(activeDemand?.checks ?? []) !== JSON.stringify(checks))
      setDemand({ scope: windowScope, device: [], servers: new Map(), checks });
  }, [activeDemand, reservations.checks, timeline, windowScope]);
  const requestPosition = useCallback(
    (index: number, last?: number) => {
      if (!timeline) return;
      const next = galleryDemand(timeline, index, galleryChecks(reservations.checks, timeline, index, last));
      setDemand((previous) =>
        previous?.scope === windowScope &&
        JSON.stringify([previous.device, previous.checks, ...previous.servers]) ===
          JSON.stringify([next.device, next.checks, ...next.servers])
          ? previous
          : { ...next, scope: windowScope }
      );
    },
    [timeline, reservations.checks, windowScope]
  );
  const deviceInterrupted = showDeviceItems && deviceMedia.error === 'load' && deviceMedia.hasMore;
  const mixedFeed: { hasMore: boolean; items: GalleryItem[]; nextSourceId?: string } = timeline
    ? { hasMore: false, items: [...deviceGalleryItems, ...serverGalleryItems] }
    : showDeviceItems
      ? mergeGalleryFeedSources<GalleryItem>([
          {
            id: 'server',
            items: serverGalleryItems,
            boundary,
            hasMore: !deviceMedia.offline && hasMorePhotos,
            pending: isPending && serverGalleryItems.length === 0,
          },
          {
            id: 'device',
            items: deviceGalleryItems,
            hasMore: deviceMedia.hasMore && !deviceInterrupted,
            pending: deviceMedia.loading,
            showAllLoaded: true,
          },
        ])
      : { items: serverGalleryItems, hasMore: hasMorePhotos, nextSourceId: hasMorePhotos ? 'server' : undefined };
  const mergedItems = mergeGalleryPairs(
    mixedFeed.items,
    deviceMediaServer?.id ?? '',
    pairIds,
    (server, local) =>
      server.type === 'photo' && local.type === 'device-photo'
        ? {
            ...server,
            thumbnailPath: deviceMedia.offline ? undefined : server.thumbnailPath,
            capturedAt: local.capturedAt,
            createdAt: local.createdAt,
            deviceId: local.id,
            deviceItem: local.deviceItem,
            badgeStatus: deviceMedia.moves[local.id] ? 'moved' : local.badgeStatus,
            personalStatus: deviceMedia.moves[local.id] ? deviceMedia.statuses[local.id] : undefined,
          }
        : server,
    showDeviceItems ? reservations.reserved : undefined,
    serverGalleryItems
  );
  // A vertical anchor cannot compensate for a change of column during a
  // press or drag. Commit the new order together once the finger lifts.
  const touchScope = JSON.stringify([groupBy, viewMode, excludedGroupFilterKey, deviceMedia.permission?.status]);
  // A new connection can join a local-only grid during a long press. Drop
  // the snapshot immediately if access to its original rows changes.
  const hold =
    touch &&
    isFocused &&
    showDeviceItems &&
    touch.scope === touchScope &&
    touch.first === deviceMedia.items[0] &&
    touch.items.every(
      (item) =>
        item.type === 'device-photo' ||
        (hasAccess(item) &&
          scopedServers.some((server) => server.id === item.serverId && server.client.account?.id === item.accountId))
    );
  const activeTimeline = hold ? touch.timeline : timeline;
  const galleryItems = hold
    ? touch.items
    : timeline
      ? mergedItems
          .filter((item) => timeline.index.has(galleryTileKey(item)))
          .sort((a, b) => timeline.index.get(galleryTileKey(a))! - timeline.index.get(galleryTileKey(b))!)
      : mergedItems;
  const startTouch = showDeviceItems
    ? () =>
        setTouch(
          (current) => current ?? { scope: touchScope, items: galleryItems, first: deviceMedia.items[0], timeline }
        )
    : undefined;
  const endTouch = () => {
    if (!scrolling.current) setTouch(undefined);
  };
  useEffect(() => {
    if (touch && !hold) {
      scrolling.current = false;
      setTouch(undefined);
    }
  }, [touch, hold]);
  const serverAvailable = !showDeviceItems || (!deviceMedia.offline && !isPending);
  const galleryPending = !galleryItems.length && (isPending || devicePending || reservations.pending);
  const serverPaused = serverAvailable && feedPaused;
  const canPagePhone = showDeviceItems && deviceMedia.hasMore && !deviceInterrupted;
  const galleryLoadingMore =
    (serverAvailable && isLoadingMore && !canPagePhone) || (showDeviceItems && deviceMedia.loadingMore);
  const listState = getListState(
    galleryItems.length,
    galleryPending || isFetching || isGroupsFetching || (showDeviceItems && deviceMedia.loading),
    galleryLoadingMore
  );
  const starting = useStartupLoader(isFocused && listState !== 'loading');

  const windowFull = mergedItems.length >= mixedWindow.target;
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
      !mixedFeed.nextSourceId ||
      galleryLoadingMore ||
      deviceMedia.loading ||
      paused ||
      windowFull
    ) {
      return;
    }
    const local =
      nextGalleryPage(mixedFeed.nextSourceId, canPagePhone, isLoadingMore, mixedWindow.serverPages) === 'device';
    if (local) {
      void deviceMedia.loadMore();
    } else {
      loadMore();
    }
    setMixedWindow((current) => ({
      ...current,
      remaining: current.remaining - 1,
      serverPages: current.serverPages + Number(!local),
    }));
  }, [
    isFocused,
    canPagePhone,
    isLoadingMore,
    deviceMedia.loading,
    deviceMedia.loadMore,
    galleryLoadingMore,
    galleryPending,
    loadMore,
    mixedFeed.hasMore,
    mixedFeed.nextSourceId,
    mixedWindow.serverPages,
    paused,
    windowFull,
    showDeviceItems,
  ]);
  const serverErrors = mergeServerErrors(groupErrors, feedErrors);
  const loadedPhotos = galleryItems.filter(
    (item): item is GalleryPhotoItem | GalleryDevicePhotoItem =>
      item.type === 'photo' || (item.type === 'device-photo' && Boolean(item.localUri))
  );
  const photos = activeTimeline && viewerKey ? viewerWindow(activeTimeline, loadedPhotos, viewerKey) : loadedPhotos;
  const viewerPosition = viewerKey ? activeTimeline?.index.get(viewerKey) : undefined;
  useEffect(() => {
    if (viewerPosition !== undefined) requestPosition(viewerPosition);
  }, [requestPosition, viewerPosition]);
  const selectedItems = Object.values(selectedItemMap).filter(
    (item) => item.type === 'device-photo' || hasAccess(item)
  );
  const selectedPhotos = selectedItems.filter((item): item is GalleryPhotoItem => item.type === 'photo');
  const selectedDevicePhotos = selectedItems.filter(
    (item): item is GalleryDevicePhotoItem => item.type === 'device-photo'
  );
  const selectedAlbums = selectedItems.filter((item): item is GalleryAlbumItem => item.type === 'album');
  const selectedItemKeys = new Set(selectedItems.map(galleryTileKey));
  const photoGroups = (photos: GalleryPhotoItem[]) => {
    const byServer = idsByServer(photos);
    return galleryServers.flatMap((server) => {
      const photoIds = byServer.get(server.id);
      return photoIds ? [{ server, photoIds }] : [];
    });
  };
  const { sources, visible } = gallerySources(galleryServers, groups, galleryItems);
  const showSources = visible.length > 0 && (sources.size > 1 || galleryServers.length > 1);
  const selection = gallerySelection(selectedItems, sources);
  const { group: selectedGroup, editable: canEditSelection, canTrash: canTrashSelection } = selection;
  const selectedServer = selectedGroup
    ? (servers.find((server) => server.id === selectedGroup.serverId) ?? null)
    : null;
  const selectionCount =
    width < 360 || (width < theme.breakpointNumbers.sm && selectedAlbums.length && selectedPhotos.length)
      ? String(selectedItems.length)
      : formatSelectionCount(t, selectedPhotos.length + selectedDevicePhotos.length, selectedAlbums.length);
  const albumSource = currentAlbum && sources.get(getGroupKey(currentAlbum));
  const currentAlbumGroup = albumSource?.group;
  const selectedCurrentAlbumPhotos = currentAlbum
    ? selectedPhotos.filter((photo) => photo.parentAlbumId === currentAlbum.id)
    : [];
  const canCreateAlbum = currentAlbum
    ? Boolean(currentAlbumGroup && canEditGroup(currentAlbumGroup))
    : groups.some(canEditGroup) || servers.some((server) => server.hidden);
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
  // The Camera Roll day can arrive well before the corresponding server page.
  // Only offer the verified ID as a fallback while no group filter could hide it.
  const accountId = deviceMediaServer?.client.account?.id;
  const authorization = deviceMediaServer?.client.getAuthHeaders().Authorization;
  const fallback =
    showDeviceItems &&
    !deviceMedia.offline &&
    accountId &&
    authorization &&
    deviceMediaServer?.client.status === ClientStatus.LOGGED_IN &&
    !excludedGroupIdsByServer.has(deviceMediaServer.id)
      ? { serverId: deviceMediaServer.id, client: deviceMediaServer.client, accountId, authorization }
      : undefined;
  const gridItems = !fallback
    ? galleryItems
    : galleryItems.map((item) => {
        if (item.type !== 'device-photo' || deviceMedia.statuses[item.id] !== 'on-server') return item;
        const mediaId = deviceMedia.mediaIds[item.id];
        if (!mediaId) return item;
        const backupThumbnail = {
          serverId: fallback.serverId,
          accountId: fallback.accountId,
          authorization: fallback.authorization,
          uri: fallback.client.photo.thumbnailUrl(mediaId),
        };
        return { ...item, backupThumbnail };
      });
  const galleryGroups = activeTimeline ? [] : groupGalleryItems(gridItems, formatGroup);
  const loadedTiles = activeTimeline ? new Map(gridItems.map((item) => [galleryTileKey(item), item])) : undefined;
  const viewerItems: MediaViewerSource[] = !viewerKey
    ? []
    : photos.map((item) => {
        if (item.type === 'photo') {
          return { kind: 'media', serverId: item.serverId, mediaId: item.id, gallery: item };
        }
        const mediaId = deviceMedia.statuses[item.id] === 'on-server' && deviceMedia.mediaIds[item.id];
        return {
          kind: 'device-media',
          id: item.id,
          name: item.filename,
          uri: item.localUri ?? '',
          mimeType: item.mimeType,
          size: item.size ?? 0,
          createdAt: item.capturedAt ?? item.createdAt,
          modifiedAt: item.modifiedAt,
          deviceItem: item.deviceItem,
          backup:
            fallback && mediaId ? { serverId: fallback.serverId, accountId: fallback.accountId, mediaId } : undefined,
        };
      });
  const photoIndexByKey = indexGalleryPhotos(photos);
  // Resolve a selection from the same authorized rows as the grid. A late
  // match also changes which actions are available for the selected photo.
  useEffect(() => {
    if (!showDeviceItems || !selectedItems.length) return;
    const current = new Map(galleryItems.map((item) => [galleryTileKey(item), item]));
    const next = selectedItems.flatMap((item) => {
      const key = galleryTileKey(item);
      const index = photoIndexByKey.get(key);
      return current.get(key) ?? (index === undefined ? (activeTimeline?.index.has(key) ? item : []) : photos[index]);
    });
    if (
      next.length === selectedItems.length &&
      next.every((item, index) => {
        const old = selectedItems[index];
        return (
          item.type === old.type &&
          item.id === old.id &&
          item.serverId === old.serverId &&
          (item.type !== 'photo' ||
            old.type !== 'photo' ||
            (item.deviceId === old.deviceId && item.badgeStatus === old.badgeStatus && item.version === old.version))
        );
      })
    )
      return;
    // Keep an upload selection on the phone until all selected items pair.
    if (next.some((item) => item.type === 'device-photo') && next.some((item) => item.type !== 'device-photo')) return;
    setSelectedItemMap(Object.fromEntries(next.map((item) => [galleryItemKey(item), item])));
  }, [activeTimeline, galleryItems, photoIndexByKey, photos, selectedItems, showDeviceItems]);
  const selectedPhotoIndex = viewerKey ? (photoIndexByKey.get(viewerKey) ?? null) : null;
  useEffect(() => {
    if (viewerKey && selectedPhotoIndex === null && !deviceMedia.loading && !isPending) setViewerKey(null);
  }, [deviceMedia.loading, isPending, selectedPhotoIndex, viewerKey]);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const setSelectedPhotoIndex = useCallback((index: number | null) => {
    const photo = index === null ? undefined : photosRef.current[index];
    setViewerKey(photo ? galleryTileKey(photo) : null);
  }, []);
  const returnPhoto = useRef<GalleryPhotoItem | GalleryDevicePhotoItem | null>(null);
  const closeViewer = () => {
    if (selectedPhotoIndex === null) return;
    const photo = photos[selectedPhotoIndex];
    returnPhoto.current = photo;
    if (isTv) setPreferredItemKey(galleryTileKey(photo));
    setViewerKey(null);
  };
  // Wait for the modal to release focus before moving the gallery on web.
  useEffect(() => {
    if (viewerKey !== null || !returnPhoto.current) return;
    galleryGridRef.current?.revealPhoto(returnPhoto.current);
    returnPhoto.current = null;
  }, [viewerKey]);

  const handleToggleItemSelection = useCallback(
    (item: GalleryItem, intent?: 'add') => {
      if (isTv) return;
      const key = galleryItemKey(item);
      setSelectedItemMap((current) => {
        const selectedKey = current[key] ? key : galleryTileKey(item);
        if (current[selectedKey]) {
          if (intent === 'add') return current;
          const next = { ...current };
          delete next[selectedKey];
          return next;
        }
        // Uploads and server actions cannot share a selection. Only a tap can switch between them.
        const first = Object.values(current)[0];
        if (first && (item.type === 'device-photo') !== (first.type === 'device-photo')) {
          return intent === 'add' ? current : { [key]: item };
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

  const archiveAction =
    !isTv && !selectedAlbums.length && selectedPhotos.length && !download.isPending
      ? {
          icon: download.DownloadIcon,
          label: download.zipLabel,
          onPress: () => download.mutate(galleryArchive(selection.selected, servers)),
        }
      : undefined;

  const reviewSelection = () => {
    openModal(
      <GallerySelectionReview
        selected={selection.selected}
        archiveAction={archiveAction}
        onDeselect={(items) => {
          setSelectedItemMap((current) => {
            const next = { ...current };
            for (const item of items) delete next[galleryItemKey(item)];
            return next;
          });
        }}
      />
    );
  };

  const handleUploadDeviceSelection = (selected: DeviceMediaItem[]) => {
    if (!selected.length) return;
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
      ...result.completedPhotoIds.map((id) => galleryItemKey({ serverId, id, type: 'photo' })),
      ...result.completedAlbumIds.map((id) => galleryItemKey({ serverId, id, type: 'album' })),
    ]);

    setSelectedItemMap((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !completedKeys.has(key)))
    );
    setSelectedPhotoIndex(null);
  };

  const handleOpenAlbum = useCallback(
    (item: GalleryAlbumItem) => {
      setPreferredItemKey(null);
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
    },
    [setSelectedPhotoIndex]
  );

  const returnToDepth = (depth: number) => {
    const child = albumPath[depth];
    if (isTv && child) setPreferredItemKey(galleryTileKey({ ...child, type: 'album' }));
    setAlbumPath((current) => current.slice(0, depth));
    setSelectedPhotoIndex(null);
  };

  const handleSearchAlbumSelect = (album: AlbumSearchItem) => {
    setPreferredItemKey(null);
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
          invalidateGalleryQueries(queryClient);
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
          invalidateGalleryQueries(queryClient);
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
          <TitleDetails>
            <Text numberOfLines={1}>{album.name}</Text>
            <Text.Caption color={theme.colors.text.secondary} numberOfLines={1}>
              {[
                sources.get(getGroupKey(album))?.label ?? album.label,
                ...album.path.map((pathItem) => pathItem.name),
              ].join(' / ')}
            </Text.Caption>
          </TitleDetails>
        </AlbumSearchResult>
      );
    });

  const invalidateMatches = (serverId: string, mediaIds: string[]) => {
    const accountId = serversById.get(serverId)?.client.account?.id;
    if (!accountId) return;
    void invalidateDeviceMediaMatches(serverId, accountId, mediaIds)
      .then((ids) => publishDeviceMediaStatuses({ serverId, accountId }, ids))
      .catch(() => toast.error(t('phone.checkFailed')));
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
      run: () => Promise<{ count: number }>;
    }[];
    messages: {
      success: (count: number) => string;
      failure: (count: number) => string;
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
    const failedServerCount = new Set(failures.map(({ task }) => task.serverId)).size;

    if (successCount > 0) {
      if (action === 'trash') {
        for (const task of successful) {
          if (task.count) invalidateMatches(task.serverId, task.photoIds);
        }
      }
      onSuccess(successful);
      toast.success(messages.success(successCount));
    }

    if (failedServerCount > 0) {
      const serverLabels = [
        ...new Set(failures.map(({ task }) => serversById.get(task.serverId)?.label ?? task.serverId)),
      ].join(', ');
      const reason = [...new Set(failures.map(({ reason: failure }) => tApiErr(t, failure, 'genericError')))].join(
        '; '
      );
      toast.error(
        t('gallery.serverFailed', {
          actionFailure: messages.failure(failedServerCount),
          server: serverLabels,
          reason,
        })
      );
    }

    setPendingAction(null);
  };

  const finishPhotoAction = (successful: { serverId: string; photoIds: string[] }[]) => {
    const successfulKeys = new Set(
      successful.flatMap(({ serverId, photoIds }) => photoIds.map((photoId) => `${serverId}:${photoId}`))
    );
    setSelectedItemMap((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !successfulKeys.has(key)))
    );
    setSelectedPhotoIndex(null);
    invalidateGalleryQueries(queryClient);
  };

  const editCaptureDates = () => {
    const first = selectedPhotos[0];
    openModal(
      <CaptureDateModal
        initialDate={selectedPhotos.length === 1 ? (first.capturedAt ?? first.createdAt) : undefined}
        count={selectedPhotos.length}
        onSave={(change) =>
          void runServerTasks({
            action: 'capture-date',
            tasks: photoGroups(selectedPhotos).map(({ server, photoIds }) => ({
              serverId: server.id,
              photoIds,
              run: () => server.client.photo.changeCaptureDate({ photoIds, ...change }),
            })),
            messages: {
              success: (count) => t('gallery.capture.saved', { count }),
              failure: () => t('gallery.capture.failed'),
            },
            onSuccess: (successful) => {
              for (const { serverId } of successful) {
                void queryClient.invalidateQueries({ queryKey: ['media-info', serverId] });
              }
              finishPhotoAction(successful);
            },
          })
        }
      />
    );
  };

  const handleSelectedPhotoAction = (action: SelectedPhotoAction, confirmed = false) => {
    if (action === 'remove-from-album') {
      if (!currentAlbum || selectedPhotos.length === 0) {
        return;
      }
      if (!canRemoveFromAlbum) {
        toast.error(t('gallery.oneGroup'));
        return;
      }
    } else {
      if (selectedPhotos.length === 0) {
        return;
      }
      if (!canEditSelection) {
        toast.error(t('gallery.oneGroup'));
        return;
      }
    }

    const config = selectedActions[action];
    const photosForAction = action === 'remove-from-album' ? selectedCurrentAlbumPhotos : selectedPhotos;
    const confirmation = config.confirm?.(photosForAction.length);
    if (confirmation && !confirmed) {
      openModal(
        <ConfirmModal
          title={confirmation.title}
          message={confirmation.message}
          confirmLabel={t('continue')}
          onConfirm={async () => {
            await handleSelectedPhotoAction(action, true);
          }}
        />
      );
      return;
    }

    return runServerTasks({
      action,
      tasks: photoGroups(photosForAction).map(({ server, photoIds }) => ({
        serverId: server.id,
        photoIds,
        run: () => config.run(server, photoIds),
      })),
      messages: config,
      onSuccess: finishPhotoAction,
    });
  };

  const albumBreadcrumbItems = currentAlbum
    ? [
        {
          key: 'gallery-root',
          label: albumSource?.label ?? t('nav.gallery'),
          onPress: () => returnToDepth(0),
        },
        ...albumPath.map((album, index) => ({
          key: `${album.serverId}:${album.id}`,
          label: album.name,
          onPress: index === albumPath.length - 1 ? undefined : () => returnToDepth(index + 1),
        })),
      ]
    : [];

  const handleOpenCreateAlbumModal = () => {
    if (selectedItems.length > 0 && (!selectedServer || !selectedGroup || !canEditSelection)) {
      toast.error(t('albums.createGroup'));
      return;
    }

    if (!servers.length) {
      toast.error(t('connections.empty'));
    } else
      openModal(
        <GalleryCreateAlbumModal
          groups={groups}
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
              invalidateGalleryQueries(queryClient);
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
      toast.error(t('albums.addGroup'));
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
      toast.error(t('gallery.oneGroup'));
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

  const canLoadMore = mixedFeed.hasMore && !galleryPending && !galleryLoadingMore;
  const requestMore = () => {
    if (!canLoadMore) return;
    if (showDeviceItems) setMixedWindow(nextWindow(galleryItems.length));
    if (!showDeviceItems || serverPaused) loadMore();
  };

  // A page can contain only albums or matched copies. Keep looking while the
  // feed grows, but leave a stalled cursor for an explicit Next press.
  const prefetchedLength = useRef<number | null>(null);
  useEffect(() => {
    if (selectedPhotoIndex === null || photos.length - 1 - selectedPhotoIndex > VIEWER_PREFETCH_DISTANCE) {
      prefetchedLength.current = null;
      return;
    }
    if (
      !isFocused ||
      !canLoadMore ||
      (showDeviceItems && !windowFull && !paused) ||
      (prefetchedLength.current !== null && prefetchedLength.current >= galleryItems.length)
    ) {
      return;
    }
    prefetchedLength.current = galleryItems.length;
    requestMore();
  });

  // Android can throttle the last scroll sample. Use the unthrottled end
  // events for both the tile window and the next page threshold.
  const androidGrid = showDeviceItems && Platform.OS === 'android';
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (scrubbing.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    galleryScrollMetricsRef.current = {
      contentHeight: contentSize.height,
      offsetY: contentOffset.y,
      viewportHeight: layoutMeasurement.height,
    };
    galleryGridRef.current?.updateViewport(true);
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
    }
    galleryGridRef.current?.updateViewport();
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

  const seek = useCallback((offsetY: number) => {
    galleryScrollMetricsRef.current.offsetY = offsetY;
    if (!scrubbing.current) galleryScrollViewRef.current?.scrollTo({ y: offsetY, animated: false });
    galleryGridRef.current?.updateViewport(true);
  }, []);
  const setScrubbing = useCallback(
    (active: boolean) => {
      scrubbing.current = active;
      galleryGridRef.current?.setScrubbing(active);
      // Interrupt momentum on press. The last requested pixel is also the
      // normal ScrollView position after release.
      seek(galleryScrollMetricsRef.current.offsetY);
    },
    [seek]
  );

  const handleUploadButtonPress = () => {
    if (Platform.OS !== 'web' && selectedDevicePhotos.length > 0) {
      handleUploadDeviceSelection(selectedDevicePhotos.map((item) => item.deviceItem));
      return;
    }
    if (!servers.length) {
      toast.error(t('connections.empty'));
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
    setShowDeviceMedia(true);
    if (viewMode === 'albums-only') setViewMode('photos-only');
  };

  const editHint = canEditSelection
    ? undefined
    : t(selection.selected.some((source) => !source.group) ? 'gallery.review.unknown' : 'gallery.review.edit');
  const oneSourceHint = selection.mixed ? t('gallery.review.oneSource') : undefined;
  const albumHint = [oneSourceHint, editHint].filter(Boolean).join(' · ');
  const transferHint = [
    selection.hasAlbums && t('gallery.review.noAlbums'),
    selection.incomplete && t('gallery.review.incomplete'),
    editHint,
  ]
    .filter(Boolean)
    .join(' · ');
  const restricted = !canEditSelection || (selectedPhotos.length > 0 && !selection.canTransfer);
  const sourceBar = (
    <GallerySourceBar
      visible={visible}
      selected={selection.selected}
      restricted={restricted}
      onReview={reviewSelection}
    />
  );
  const movedSelection = selectedPhotos.flatMap((item) =>
    item.badgeStatus === 'moved' && item.deviceItem ? [item.deviceItem] : []
  );
  const shareItems = selection.selected[0]?.items;
  const selectionActions = selectedDevicePhotos.length ? (
    <Button
      loading={hasActiveFileUploads || hasActiveDeviceMediaUploads}
      disabled={!servers.length}
      onPress={handleUploadButtonPress}
    >
      <Icon.CloudUpload size={20} aria-hidden />
      {t('upload')}
    </Button>
  ) : (
    <PageOptionsDropdown kind="actions" label={t('actions')}>
      {({ closeAndRun }) => (
        <>
          {archiveAction && <MenuAction {...archiveAction} onPress={() => closeAndRun(archiveAction.onPress)} />}
          {shareItems && canEditSelection && !isTv && (
            <MenuAction
              icon={Icon.Share}
              label={t('sharing.create')}
              disabled={selection.mixed || actionPending}
              hint={selection.mixed ? t('sharing.oneGroup') : undefined}
              onPress={() =>
                closeAndRun(() =>
                  openModal(
                    <ShareLinkModal
                      source={{
                        serverId: shareItems[0].serverId,
                        groupId: shareItems[0].groupId,
                        items: shareItems.map((item) => ({
                          kind: item.type === 'album' ? 'album' : 'media',
                          name: item.name ?? t('sharing.galleryItem'),
                          target: item.id,
                        })),
                      }}
                    />
                  )
                )
              }
            />
          )}
          {movedSelection.length > 0 && movedSelection.length === selectedItems.length && (
            <MenuAction
              icon={Icon.CloudUpload}
              label={t('collision.again')}
              hint={t('phone.status.moved')}
              onPress={() => closeAndRun(() => handleUploadDeviceSelection(movedSelection))}
            />
          )}
          {selectedPhotos.length > 0 && (
            <MenuAction
              icon={Icon.Copy}
              label={t('files.moveCopy')}
              onPress={() =>
                closeAndRun(() =>
                  openModal(<GalleryTransferModal photos={selectedPhotos} onQueued={handleClearSelection} />)
                )
              }
              disabled={!selection.canTransfer || actionPending}
              hint={transferHint}
            />
          )}
          {!selectedAlbums.length && (
            <MenuAction
              icon={Icon.CalendarDays}
              label={t(selectedPhotos.length === 1 ? 'gallery.capture.edit' : 'gallery.capture.offset')}
              onPress={() => closeAndRun(editCaptureDates)}
              disabled={!canEditSelection || actionPending}
              hint={editHint}
            />
          )}
          <MenuAction
            icon={Icon.Folder}
            label={t('albums.add')}
            onPress={() => closeAndRun(handleOpenAddToAlbumModal)}
            disabled={!selectedGroup || !canEditSelection || actionPending}
            hint={albumHint}
          />
          <MenuAction
            icon={Icon.Plus}
            label={t('albums.fromSelection')}
            onPress={() => closeAndRun(handleOpenCreateAlbumModal)}
            disabled={!canCreateAlbum || !selectedGroup || !canEditSelection || actionPending}
            hint={albumHint}
          />
          {currentAlbum && selectedPhotos.length > 0 && (
            <MenuAction
              icon={Icon.FolderInput}
              label={t('albums.remove')}
              onPress={() => closeAndRun(() => void handleSelectedPhotoAction('remove-from-album'))}
              disabled={!canRemoveFromAlbum || actionPending}
              hint={canRemoveFromAlbum ? undefined : (editHint ?? t('gallery.review.direct'))}
            />
          )}
          <MenuAction
            icon={Icon.Trash}
            destructive
            label={t('trashActions.move')}
            onPress={() => closeAndRun(handleTrashSelected)}
            disabled={!canTrashSelection || actionPending}
            hint={selection.hasAlbums ? albumHint : editHint}
          />
          {(!showSources || selection.mixed || restricted) && (
            <MenuAction
              icon={Icon.Info}
              label={t('gallery.review.title')}
              onPress={() => closeAndRun(reviewSelection)}
            />
          )}
        </>
      )}
    </PageOptionsDropdown>
  );

  return (
    <BaseLayout
      showsVerticalScrollIndicator={isTv}
      scrollOverlay={!isTv && <GalleryScrubber ref={scrubberRef} onSeek={seek} onDrag={setScrubbing} />}
      onScroll={handleScroll}
      onScrollBeginDrag={
        startTouch
          ? () => {
              scrolling.current = true;
              startTouch();
            }
          : undefined
      }
      onScrollEndDrag={
        showDeviceItems
          ? (event) => {
              scrolling.current = false;
              endTouch();
              handleScroll(event);
            }
          : undefined
      }
      onMomentumScrollEnd={androidGrid ? handleScroll : undefined}
      onLayout={handleScrollLayout}
      onContentSizeChange={handleScrollContentSizeChange}
      scrollEventThrottle={16}
      removeClippedSubviews={Platform.OS !== 'web'}
      refreshing={listState === 'refreshing'}
      refresh={{
        page: 'gallery',
        refreshDeviceMedia: showDeviceItems ? deviceMedia.refresh : undefined,
        onRefreshStart: isTv ? () => setPreferredItemKey(lastFocusedItemKey.current) : undefined,
      }}
      title={t('nav.gallery')}
      active={viewerKey === null}
      back={currentAlbum ? { onPress: () => returnToDepth(albumPath.length - 1) } : undefined}
      search={{
        label: t('albums.search'),
        value: albumSearchQuery,
        onChangeText: searchAlbums,
        results: <SearchResults options={albumSearchOptions} errors={albumSearchErrors} />,
      }}
      options={
        <GalleryOptions
          viewModeOptions={galleryViewModeOptions}
          viewMode={viewMode}
          onViewModeChange={(mode) => {
            setViewMode(mode);
            if (mode === 'albums-only') setShowDeviceMedia(false);
          }}
          groupByOptions={groupByOptions}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          groupFilter={{ groups, servers, isGroupIncluded, handleToggleIncludedGroup }}
          showDeviceMediaToggle={!isTv && Platform.OS !== 'web' && !currentAlbum}
          showDeviceMedia={showDeviceMedia}
          onShowDeviceMediaChange={handleShowDeviceMediaChange}
        />
      }
      action={
        !isTv && (
          <UploadDropdown
            kind="gallery"
            inAlbum={!!currentAlbum}
            canUpload={servers.length > 0 && (!currentAlbum || canEditAlbum)}
            canCreateAlbum={canCreateAlbum}
            onCreateAlbum={handleOpenCreateAlbumModal}
            onUpload={handleUploadButtonPress}
          />
        )
      }
      selection={
        isSelectionMode
          ? {
              label: t('gallery.selected', { itemCount: selectionCount }),
              onClear: handleClearSelection,
              actions: selectionActions,
            }
          : undefined
      }
      subheader={
        download.isPending ? (
          <WrappingRow style={{ justifyContent: 'center' }}>
            <Text.S>{t('gallery.archive.preparing')}</Text.S>
            <Button size="small" variant="secondary" onPress={download.cancel}>
              {t('cancel')}
            </Button>
          </WrappingRow>
        ) : currentAlbum ? (
          <AlbumHeader>
            {isSelectionMode ? (
              sourceBar
            ) : (
              <AlbumTrail
                items={albumBreadcrumbItems}
                canEdit={!isTv && canEditAlbum}
                onDelete={handleOpenDeleteAlbumModal}
                onRename={() => handleOpenManageAlbumModal('rename')}
                onMove={() => handleOpenManageAlbumModal('move')}
              />
            )}
          </AlbumHeader>
        ) : showSources ? (
          sourceBar
        ) : null
      }
      scrollerRef={galleryScrollViewRef}
      noMaxWidth
    >
      <ServerErrors disconnected="visible" errors={serverErrors} />
      {showCameraRoll && !devicePending ? (
        <>
          {deviceMedia.capability === 'expo-go' ? (
            <CompactStack>
              <Text.H3>{t('phone.expoGo.title')}</Text.H3>
              <Text.S color={theme.colors.text.secondary}>{t('phone.expoGo.help')}</Text.S>
            </CompactStack>
          ) : deviceMedia.capability === 'unsupported' ? (
            <Text.S color={theme.colors.text.secondary}>{t('phone.unsupported')}</Text.S>
          ) : deviceMedia.permission && !deviceMedia.permission.granted ? (
            <PermissionNotice description={t('phone.permission.settingsHelp')} />
          ) : deviceMedia.permission?.granted ? (
            <>
              {deviceMedia.permission.status === 'limited' ? (
                <WrappingRow>
                  <DeviceMediaMessage>{t('phone.permission.limited')}</DeviceMediaMessage>
                  <Button
                    variant="secondary"
                    onPress={() => void deviceMedia.changeLimitedSelection()}
                    loading={deviceMedia.loading}
                  >
                    {t('phone.permission.manage')}
                  </Button>
                </WrappingRow>
              ) : null}
              {deviceTargets.length > 1 ? (
                <Select
                  label={t('phone.server')}
                  closeLabel={t('close')}
                  options={deviceTargets.map((server) => ({ label: server.label, value: server.id }))}
                  value={deviceMediaServer?.id ?? ''}
                  onValueChange={setDeviceMediaServerId}
                />
              ) : null}
              {listState !== 'empty' && !deviceMedia.items.length && !deviceMedia.loading && !deviceMedia.error ? (
                <Text.S center color={theme.colors.text.secondary}>
                  {t('phone.noAssets')}
                </Text.S>
              ) : null}
            </>
          ) : null}
          {deviceMedia.error && deviceMedia.error !== 'check' ? (
            <Text.S color={theme.colors.error.default}>
              {t(deviceMedia.error === 'load' ? 'phone.loadFailed' : 'phone.accessFailed')}
            </Text.S>
          ) : null}
        </>
      ) : null}

      {listState === 'loading' && !starting ? (
        <LoadingState label={t(devicePending ? 'phone.loading' : 'gallery.loading')} />
      ) : listState === 'empty' ? (
        <EmptyState
          description={currentAlbum ? t('albums.empty') : t('gallery.empty')}
          action={
            !isTv && (
              <Button
                onPress={currentAlbum || Platform.OS !== 'web' ? handleOpenCreateAlbumModal : handleUploadButtonPress}
                disabled={currentAlbum || Platform.OS !== 'web' ? !canCreateAlbum : !servers.length}
                style={{ alignSelf: 'flex-start' }}
              >
                <Icon.Plus size={18} />
                <Text.S>
                  {currentAlbum ? t('albums.newSub') : Platform.OS === 'web' ? t('upload') : t('albums.new')}
                </Text.S>
              </Button>
            )
          }
        />
      ) : null}

      <GalleryGrid
        ref={galleryGridRef}
        scrubberRef={scrubberRef}
        onTouchStart={startTouch}
        onTouchEnd={showDeviceItems ? endTouch : undefined}
        virtualize={!isTv}
        onFillViewport={
          androidGrid && isFocused && mixedFeed.hasMore && !deviceInterrupted && (!paused || galleryLoadingMore)
            ? () => {
                if (windowFull) requestMore();
              }
            : undefined
        }
        onVisibleDeviceIds={deviceMedia.onVisibleDeviceIds}
        galleryGroups={galleryGroups}
        timeline={activeTimeline}
        loadedTiles={loadedTiles}
        onPosition={viewerKey ? undefined : requestPosition}
        sources={sources}
        showSourceMarks={visible.length > 1}
        columnCount={columnCount}
        isSelectionMode={isSelectionMode}
        selectedItemKeys={selectedItemKeys}
        scrollViewRef={galleryScrollViewRef}
        scrollMetricsRef={galleryScrollMetricsRef}
        onOpenAlbum={handleOpenAlbum}
        onSelectPhoto={setViewerKey}
        onToggleItemSelection={handleToggleItemSelection}
        onScrollToOffset={handleScrollToOffset}
        onItemFocus={rememberFocus}
        preferredItemKey={selectedPhotoIndex === null ? preferredItemKey : undefined}
      />

      {!galleryPending && (mixedFeed.hasMore || deviceInterrupted) && !galleryLoadingMore ? (
        deviceInterrupted || paused ? (
          <Button variant="secondary" onPress={deviceInterrupted ? deviceMedia.refresh : requestMore}>
            {t(deviceInterrupted ? 'retry' : 'gallery.loadMore')}
          </Button>
        ) : (
          <Text center color={theme.colors.text.secondary}>
            {t('gallery.scroll')}
          </Text>
        )
      ) : null}
      {showDeviceItems && deviceMedia.error === 'check' ? (
        <Text.S color={theme.colors.error.default}>{t('phone.checkFailed')}</Text.S>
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
          onClose={closeViewer}
          onLoadMore={mixedFeed.hasMore ? (deviceInterrupted ? deviceMedia.refresh : requestMore) : undefined}
          onIndexChange={setSelectedPhotoIndex}
        />
      ) : null}
    </BaseLayout>
  );
});
