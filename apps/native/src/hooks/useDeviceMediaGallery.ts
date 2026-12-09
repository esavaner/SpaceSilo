import {
  hashDeviceMediaItem,
  listDeviceMediaPage,
  openLimitedDeviceMediaPicker,
  requestDeviceMediaPermission,
  subscribeDeviceMediaLibrary,
  type DeviceMediaComponent,
  type DeviceMediaItem,
  type DeviceMediaPermissionState,
} from '@/lib/device-media-library';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { createId } from '@/utils/common';
import {
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCapability,
  resolveDeviceMediaCheckStatus,
  shouldCheckDeviceMedia,
  type DeviceMediaCapability,
} from '@/utils/device-media-status';
import { storage } from '@/utils/storage';
import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaStatus,
} from '@repo/shared/common';
import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

const INSTALLATION_ID_KEY = 'device-media-installation-id';
const LIBRARY_PAGE_SIZE = 100;

const extensionFor = (filename: string) => {
  const dot = filename.lastIndexOf('.');
  return dot < 0
    ? 'unknown'
    : filename
        .slice(dot + 1)
        .trim()
        .toLowerCase() || 'unknown';
};

const manifestRole = (component: DeviceMediaComponent) => {
  switch (component.role) {
    case 'main':
      return 'main';
    case 'live-photo-video':
    case 'paired-video':
      return 'paired-video';
    case 'xmp':
      return 'sidecar:xmp';
    case 'raw':
    case 'unknown-companion':
      return `sidecar:${extensionFor(component.filename)}`;
  }
};

const sourceIdFor = (item: DeviceMediaItem) =>
  item.sourceAlbums.find((album) => album.id.trim())?.id.trim() || `${item.platform}:library`;

const initialStatuses = (items: DeviceMediaItem[]) =>
  Object.fromEntries(items.map((item) => [item.id, getInitialDeviceMediaStatus(item.availability === 'available')]));

const mergeItems = (current: DeviceMediaItem[], next: DeviceMediaItem[]) => {
  const items = new Map(current.map((item) => [item.id, item]));
  for (const item of next) items.set(item.id, item);
  return [...items.values()].sort((left, right) => (right.modificationTime ?? 0) - (left.modificationTime ?? 0));
};

const getInstallationId = async () => {
  const stored = await storage.get(INSTALLATION_ID_KEY);
  if (stored) return stored;
  const created = createId();
  await storage.set(INSTALLATION_ID_KEY, created);
  return created;
};

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
};

export type DeviceMediaGalleryState = {
  capability: DeviceMediaCapability;
  permission: DeviceMediaPermissionState | null;
  items: DeviceMediaItem[];
  statuses: Record<string, DeviceMediaStatus>;
  loading: boolean;
  loadingMore: boolean;
  checking: boolean;
  checkProgress: { current: number; total: number } | null;
  error: 'load' | 'permission' | 'check' | null;
  hasMore: boolean;
  requestPermission: () => Promise<void>;
  changeLimitedSelection: () => Promise<void>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  checkBackupStatus: () => Promise<void>;
};

export const useDeviceMediaGallery = ({ enabled, server }: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const [permission, setPermission] = useState<DeviceMediaPermissionState | null>(null);
  const [items, setItems] = useState<DeviceMediaItem[]>([]);
  const [statuses, setStatuses] = useState<Record<string, DeviceMediaStatus>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<'load' | 'permission' | 'check' | null>(null);
  const operationRef = useRef(0);
  const checkOperationRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const itemsRef = useRef<DeviceMediaItem[]>([]);
  const nextCursorRef = useRef<string | null>(null);

  const applyStatuses = useCallback((updates: Record<string, DeviceMediaStatus>) => {
    setStatuses((current) => ({ ...current, ...updates }));
  }, []);

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (!enabled || capability !== 'available') return;
      if (!reset) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = ++operationRef.current;
      setError(null);
      if (reset) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }
      try {
        const page = await listDeviceMediaPage({
          cursor: reset ? undefined : (nextCursorRef.current ?? undefined),
          limit: LIBRARY_PAGE_SIZE,
        });
        if (operation !== operationRef.current) return;

        setPermission(page.permission);
        setNextCursor(page.nextCursor);
        nextCursorRef.current = page.nextCursor;
        if (page.error === 'enumeration-failed') {
          setError('load');
          if (reset) {
            itemsRef.current = [];
            setItems([]);
            setStatuses({});
          }
          return;
        }

        const nextItems = reset ? page.items : mergeItems(itemsRef.current, page.items);
        itemsRef.current = nextItems;
        setItems(nextItems);
        setStatuses((current) =>
          reset ? { ...initialStatuses(page.items) } : { ...current, ...initialStatuses(page.items) }
        );
      } catch (error) {
        if (operation === operationRef.current) {
          console.error('Failed to read device media permissions', error);
          setError('permission');
        }
      } finally {
        if (!reset) {
          loadMoreInFlightRef.current = false;
        }
        if (operation === operationRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [capability, enabled]
  );

  useEffect(() => {
    if (!enabled || capability !== 'available') {
      operationRef.current += 1;
      checkOperationRef.current += 1;
      setLoading(false);
      setLoadingMore(false);
      setChecking(false);
      return;
    }

    void loadPage(true);
    const unsubscribe = subscribeDeviceMediaLibrary(() => {
      void loadPage(true);
    });
    const appState = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void loadPage(true);
      }
    });
    return () => {
      unsubscribe();
      appState.remove();
    };
  }, [capability, enabled, loadPage]);

  useEffect(() => {
    checkOperationRef.current += 1;
    setCheckProgress(null);
    setStatuses(initialStatuses(itemsRef.current));
  }, [server?.id]);

  const requestPermission = async () => {
    if (!enabled || capability !== 'available') return;
    setLoading(true);
    setError(null);
    try {
      const nextPermission = await requestDeviceMediaPermission();
      setPermission(nextPermission);
      if (nextPermission.granted) {
        await loadPage(true);
      }
    } catch (error) {
      console.error('Failed to request device media permissions', error);
      setError('permission');
    } finally {
      setLoading(false);
    }
  };

  const changeLimitedSelection = async () => {
    if (!enabled || capability !== 'available') return;
    setLoading(true);
    setError(null);
    try {
      setPermission(await openLimitedDeviceMediaPicker());
      await loadPage(true);
    } catch {
      setError('permission');
    } finally {
      setLoading(false);
    }
  };

  const checkBackupStatus = async () => {
    if (!enabled || capability !== 'available' || !server || !permission?.granted || checking) return;
    const eligible = itemsRef.current.filter((item) => shouldCheckDeviceMedia(item.availability === 'available'));
    if (!eligible.length) return;

    const operation = ++checkOperationRef.current;
    setChecking(true);
    setError(null);
    setCheckProgress({ current: 0, total: eligible.length });
    applyStatuses(Object.fromEntries(eligible.map((item) => [item.id, 'checking' as const])));

    try {
      const installationId = await getInstallationId();
      const requests: Array<{ item: DeviceMediaItem; asset: DeviceMediaAssetCheckRequest }> = [];

      for (let index = 0; index < eligible.length; index += 1) {
        const item = eligible[index];
        if (operation !== checkOperationRef.current) break;
        setCheckProgress({ current: index, total: eligible.length });
        try {
          const hashed = await hashDeviceMediaItem(item);
          if (!hashed.complete) {
            applyStatuses({ [item.id]: 'unknown' });
            continue;
          }
          const components = hashed.componentResults.flatMap((component) => {
            const source = item.components.find((candidate) => candidate.identity === component.componentId);
            return component.result.sha256 && source
              ? [{ role: manifestRole(source), sha256: component.result.sha256 }]
              : [];
          });
          if (components.length !== item.components.length) {
            applyStatuses({ [item.id]: 'unknown' });
            continue;
          }
          requests.push({
            item,
            asset: {
              sourceId: sourceIdFor(item),
              assetId: item.platformAssetId,
              components,
            },
          });
        } catch {
          applyStatuses({ [item.id]: 'unknown' });
          setError('check');
        }
      }

      for (let index = 0; index < requests.length; index += DEVICE_MEDIA_CHECK_BATCH_MAX) {
        if (operation !== checkOperationRef.current) break;
        const batch = requests.slice(index, index + DEVICE_MEDIA_CHECK_BATCH_MAX);
        try {
          const response = await server.client.gallery.checkDeviceMedia({
            installationId,
            assets: batch.map(({ asset }) => asset),
          });
          const results = new Map(response.results.map((result) => [`${result.sourceId}\0${result.assetId}`, result]));
          applyStatuses(
            Object.fromEntries(
              batch.map(({ item, asset }) => [
                item.id,
                resolveDeviceMediaCheckStatus(results.get(`${asset.sourceId}\0${asset.assetId}`)?.status, true),
              ])
            )
          );
        } catch {
          applyStatuses(Object.fromEntries(batch.map(({ item }) => [item.id, 'unknown' as const])));
          setError('check');
        }
      }
      if (operation === checkOperationRef.current) {
        setCheckProgress({ current: eligible.length, total: eligible.length });
      }
    } finally {
      if (operation === checkOperationRef.current) {
        setChecking(false);
      }
    }
  };

  return {
    capability,
    permission,
    items,
    statuses,
    loading,
    loadingMore,
    checking,
    checkProgress,
    error,
    hasMore: nextCursor !== null,
    requestPermission,
    changeLimitedSelection,
    refresh: () => loadPage(true),
    loadMore: () => loadPage(false),
    checkBackupStatus,
  };
};
