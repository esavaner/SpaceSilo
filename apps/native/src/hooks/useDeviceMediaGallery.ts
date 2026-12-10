import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  deviceMediaObservationKey,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaResolvedStatus,
  type DeviceMediaStatus,
} from '@repo/shared/common';
import {
  appendDeviceMediaItems,
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  hashDeviceMediaItems,
  listDeviceMediaPage,
  openLimitedDeviceMediaPicker,
  readDeviceMediaPermission,
  requestDeviceMediaPermission,
  subscribeDeviceMediaLibrary,
  type DeviceMediaItem,
  type DeviceMediaPermissionState,
} from '@/lib/device-media-library';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import {
  emptyDeviceMediaStatusCache,
  getCachedDeviceMediaStatus,
  getDeviceMediaStatusCacheKey,
  loadDeviceMediaStatusCache,
  saveDeviceMediaStatusCache,
  type DeviceMediaStatusCache,
} from '@/utils/device-media-status-cache';
import {
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCapability,
  shouldCheckDeviceMedia,
  type DeviceMediaCapability,
} from '@/utils/device-media-status';

const LIBRARY_PAGE_SIZE = 40;

type DeviceMediaCheckResult = {
  mediaId?: string;
  status: DeviceMediaResolvedStatus;
};

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
  syncing?: boolean;
  verificationEpoch?: number;
};

export type DeviceMediaGalleryState = {
  capability: DeviceMediaCapability;
  permission: DeviceMediaPermissionState | null;
  items: DeviceMediaItem[];
  statuses: Record<string, DeviceMediaStatus>;
  mediaIds: Record<string, string | undefined>;
  loading: boolean;
  loadingMore: boolean;
  checking: boolean;
  checkProgress: { current: number; total: number } | null;
  error: 'load' | 'permission' | 'check' | null;
  hasMore: boolean;
  requestPermission: () => Promise<DeviceMediaPermissionState | null>;
  changeLimitedSelection: () => Promise<void>;
  refreshPermission: () => Promise<DeviceMediaPermissionState | null>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  checkBackupStatus: () => Promise<void>;
};

export const useDeviceMediaGallery = ({
  enabled,
  server,
  syncing = false,
  verificationEpoch = 0,
}: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const serverContextKey = serverId && accountId ? `${serverId}\0${accountId}` : null;
  const [permission, setPermission] = useState<DeviceMediaPermissionState | null>(null);
  const [items, setItems] = useState<DeviceMediaItem[]>([]);
  const [statuses, setStatuses] = useState<Record<string, DeviceMediaStatus>>({});
  const [mediaIds, setMediaIds] = useState<Record<string, string | undefined>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [checking, setChecking] = useState(false);
  const [cacheReady, setCacheReady] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<'load' | 'permission' | 'check' | null>(null);
  const operationRef = useRef(0);
  const checkOperationRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const checkingRef = useRef(false);
  const itemsRef = useRef<DeviceMediaItem[]>([]);
  const statusesRef = useRef<Record<string, DeviceMediaStatus>>({});
  const nextCursorRef = useRef<string | null>(null);
  const cacheRef = useRef<DeviceMediaStatusCache>(emptyDeviceMediaStatusCache());
  const cacheContextRef = useRef<string | null>(null);
  const cacheRefreshRef = useRef(false);
  const serverContextRef = useRef(serverContextKey);
  const syncingRef = useRef(syncing);
  const verificationEpochRef = useRef(verificationEpoch);

  serverContextRef.current = serverContextKey;
  syncingRef.current = syncing;
  verificationEpochRef.current = verificationEpoch;

  const applyStatuses = useCallback((updates: Record<string, DeviceMediaStatus>, reset = false) => {
    setStatuses((current) => {
      const next = reset ? updates : { ...current, ...updates };
      statusesRef.current = next;
      return next;
    });
  }, []);

  const applyStoredResults = useCallback(
    (targetItems: DeviceMediaItem[], reset = false) => {
      const statusUpdates: Record<string, DeviceMediaStatus> = {};
      const idUpdates: Record<string, string | undefined> = {};
      const contextKey = serverContextRef.current;
      const hasCache = contextKey && cacheContextRef.current === contextKey && !syncingRef.current;
      for (const item of targetItems) {
        const cacheKey = contextKey && serverId ? getDeviceMediaStatusCacheKey(serverId, accountId, item) : null;
        const stored = cacheKey ? cacheRef.current.entries[cacheKey] : undefined;
        const cached =
          hasCache && cacheKey
            ? getCachedDeviceMediaStatus(cacheRef.current, cacheKey, verificationEpochRef.current)
            : undefined;
        statusUpdates[item.id] =
          cached?.status ??
          (stored && cacheContextRef.current === contextKey
            ? 'checking'
            : getInitialDeviceMediaStatus(item.availability === 'available'));
        idUpdates[item.id] = stored?.mediaId;
      }
      setStatuses((current) => {
        const next = reset ? statusUpdates : { ...current, ...statusUpdates };
        statusesRef.current = next;
        return next;
      });
      setMediaIds((current) => {
        const next = reset ? {} : { ...current };
        for (const [id, mediaId] of Object.entries(idUpdates)) {
          if (mediaId) next[id] = mediaId;
          else delete next[id];
        }
        return next;
      });
    },
    [accountId, serverContextKey, serverId]
  );

  const applyCheckedResults = useCallback(
    (results: Record<string, DeviceMediaCheckResult>, resolvedItems: Map<string, DeviceMediaItem>) => {
      if (!serverContextKey || !server) return;
      const checkedAt = Date.now();
      const entries = { ...cacheRef.current.entries };
      const [serverId, currentAccountId] = serverContextKey.split('\0');
      const statusUpdates: Record<string, DeviceMediaStatus> = {};
      const idUpdates: Record<string, string | undefined> = {};
      const originalItems = new Map(itemsRef.current.map((item) => [item.id, item]));

      for (const [localId, result] of Object.entries(results)) {
        const original = originalItems.get(localId);
        const resolved = resolvedItems.get(localId) ?? original;
        statusUpdates[localId] = result.status;
        idUpdates[localId] = result.mediaId;
        if (resolved) {
          entries[getDeviceMediaStatusCacheKey(serverId, currentAccountId, resolved)] = {
            checkedAt,
            status: result.status,
            ...(result.mediaId ? { mediaId: result.mediaId } : {}),
          };
        }
      }

      cacheRef.current = { entries, version: 1 };
      cacheContextRef.current = serverContextKey;
      saveDeviceMediaStatusCache(cacheRef.current);
      applyStatuses(statusUpdates);
      setMediaIds((current) => {
        const next = { ...current };
        for (const [id, mediaId] of Object.entries(idUpdates)) {
          if (mediaId) next[id] = mediaId;
          else delete next[id];
        }
        return next;
      });
      if (resolvedItems.size > 0) {
        const nextItems = itemsRef.current.map((item) => resolvedItems.get(item.id) ?? item);
        itemsRef.current = nextItems;
        setItems(nextItems);
      }
    },
    [applyStatuses, server, serverContextKey]
  );

  const runBackupCheck = useCallback(
    async (targetItems: DeviceMediaItem[], force: boolean) => {
      if (
        checkingRef.current ||
        !enabled ||
        capability !== 'available' ||
        !server ||
        !serverContextKey ||
        !permission?.granted
      ) {
        return;
      }
      const eligible = targetItems.filter(
        (item) =>
          shouldCheckDeviceMedia(item.availability === 'available') &&
          (force || ['unchecked', 'checking'].includes(statusesRef.current[item.id]))
      );
      if (!eligible.length) return;

      const operation = ++checkOperationRef.current;
      checkingRef.current = true;
      setChecking(true);
      setError(null);
      setCheckProgress({ current: 0, total: eligible.length });
      applyStatuses(Object.fromEntries(eligible.map((item) => [item.id, 'checking' as const])));

      try {
        const installationId = await getDeviceMediaInstallationId();
        const resolvedItems = new Map<string, DeviceMediaItem>();
        const results: Record<string, DeviceMediaCheckResult> = {};
        const requests: Array<{ localId: string; asset: DeviceMediaAssetCheckRequest }> = [];
        const hashedItems = await hashDeviceMediaItems(eligible);

        for (let index = 0; index < eligible.length; index += 1) {
          const item = eligible[index];
          const hashed = hashedItems[index];
          if (operation !== checkOperationRef.current) return;
          setCheckProgress({ current: index, total: eligible.length });
          if (!hashed?.complete) {
            results[item.id] = { status: 'unknown' };
            continue;
          }
          resolvedItems.set(item.id, hashed.item);
          const components = hashed.componentResults.flatMap((component) => {
            const source = hashed.item.components.find((candidate) => candidate.identity === component.componentId);
            return component.result.sha256 && source
              ? [{ role: getDeviceMediaManifestRole(source), sha256: component.result.sha256 }]
              : [];
          });
          if (components.length !== hashed.item.components.length) {
            results[item.id] = { status: 'unknown' };
            continue;
          }
          requests.push({
            localId: item.id,
            asset: {
              sourceId: getDeviceMediaSourceId(hashed.item),
              assetId: hashed.item.platformAssetId,
              components,
            },
          });
        }

        for (let index = 0; index < requests.length; index += DEVICE_MEDIA_CHECK_BATCH_MAX) {
          if (operation !== checkOperationRef.current) return;
          const batch = requests.slice(index, index + DEVICE_MEDIA_CHECK_BATCH_MAX);
          try {
            const response = await server.client.gallery.checkDeviceMedia({
              installationId,
              assets: batch.map(({ asset }) => asset),
            });
            const responseByObservation = new Map(
              response.results.map((result) => [deviceMediaObservationKey(result), result])
            );
            for (const { localId, asset } of batch) {
              const result = responseByObservation.get(deviceMediaObservationKey(asset));
              results[localId] = {
                status: result?.status ?? 'unknown',
                ...(result?.mediaId ? { mediaId: result.mediaId } : {}),
              };
            }
          } catch {
            for (const { localId } of batch) results[localId] = { status: 'unknown' };
            setError('check');
          }
        }

        if (operation === checkOperationRef.current) {
          applyCheckedResults(results, resolvedItems);
          setCheckProgress({ current: eligible.length, total: eligible.length });
        }
      } catch (error) {
        if (operation === checkOperationRef.current) {
          console.error('Failed to verify device media backup status', error);
          applyCheckedResults(
            Object.fromEntries(eligible.map((item) => [item.id, { status: 'unknown' as const }])),
            new Map()
          );
          setError('check');
        }
      } finally {
        if (operation === checkOperationRef.current) {
          checkingRef.current = false;
          setChecking(false);
        }
      }
    },
    [applyCheckedResults, applyStatuses, capability, enabled, permission?.granted, server, serverContextKey]
  );

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (!enabled || capability !== 'available') return;
      if (!reset) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = ++operationRef.current;
      setError(null);
      if (reset) setLoading(true);
      else setLoadingMore(true);

      try {
        const page = await listDeviceMediaPage({
          cursor: reset ? undefined : (nextCursorRef.current ?? undefined),
          limit: LIBRARY_PAGE_SIZE,
          resolveDetails: false,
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
            applyStoredResults([], true);
          }
          return;
        }

        const nextItems = reset ? page.items : appendDeviceMediaItems(itemsRef.current, page.items);
        itemsRef.current = nextItems;
        setItems(nextItems);
        applyStoredResults(reset ? page.items : page.items, reset);
      } catch (error) {
        if (operation === operationRef.current) {
          console.error('Failed to read device media permissions', error);
          setError('permission');
        }
      } finally {
        if (!reset) loadMoreInFlightRef.current = false;
        if (operation === operationRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [applyStoredResults, capability, enabled]
  );

  useEffect(() => {
    let canceled = false;
    cacheContextRef.current = null;
    setCacheReady(false);
    applyStoredResults(itemsRef.current, true);
    if (!serverContextKey) {
      cacheRef.current = emptyDeviceMediaStatusCache();
      setCacheReady(true);
      return;
    }
    void loadDeviceMediaStatusCache().then((cache) => {
      if (canceled || serverContextRef.current !== serverContextKey) return;
      cacheRef.current = cache;
      cacheContextRef.current = serverContextKey;
      applyStoredResults(itemsRef.current, true);
      setCacheReady(true);
    });
    return () => {
      canceled = true;
    };
  }, [applyStoredResults, serverContextKey]);

  useEffect(() => {
    if (syncing && cacheReady && cacheContextRef.current === serverContextKey) {
      applyStoredResults(itemsRef.current, true);
    }
  }, [applyStoredResults, cacheReady, serverContextKey, syncing, verificationEpoch]);

  useEffect(() => {
    if (!cacheReady || syncing || verificationEpoch <= 0 || !serverContextKey) return;
    let canceled = false;
    cacheRefreshRef.current = true;
    void loadDeviceMediaStatusCache().then((cache) => {
      if (canceled || serverContextRef.current !== serverContextKey) return;
      cacheRef.current = cache;
      cacheContextRef.current = serverContextKey;
      applyStoredResults(itemsRef.current, true);
      cacheRefreshRef.current = false;
    });
    return () => {
      canceled = true;
      cacheRefreshRef.current = false;
    };
  }, [applyStoredResults, cacheReady, serverContextKey, syncing, verificationEpoch]);

  useEffect(() => {
    if (!enabled || capability !== 'available') {
      operationRef.current += 1;
      checkOperationRef.current += 1;
      setLoading(false);
      setLoadingMore(false);
      setChecking(false);
      checkingRef.current = false;
      return;
    }

    void loadPage(true);
    const unsubscribe = subscribeDeviceMediaLibrary(() => {
      void loadPage(true);
    });
    const appState = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') void loadPage(true);
    });
    return () => {
      unsubscribe();
      appState.remove();
    };
  }, [capability, enabled, loadPage]);

  useEffect(() => {
    if (
      !enabled ||
      !cacheReady ||
      cacheRefreshRef.current ||
      cacheContextRef.current !== serverContextKey ||
      syncing ||
      verificationEpoch <= 0 ||
      checking ||
      !permission?.granted ||
      !server
    ) {
      return;
    }
    const unchecked = itemsRef.current.filter((item) =>
      ['unchecked', 'checking'].includes(statusesRef.current[item.id])
    );
    if (unchecked.length > 0) void runBackupCheck(unchecked.slice(0, LIBRARY_PAGE_SIZE), false);
  }, [
    cacheReady,
    checking,
    enabled,
    items.length,
    permission?.granted,
    runBackupCheck,
    server,
    serverContextKey,
    syncing,
    verificationEpoch,
  ]);

  useEffect(() => {
    checkOperationRef.current += 1;
    checkingRef.current = false;
    setChecking(false);
    setCheckProgress(null);
  }, [serverContextKey]);

  const requestPermission = useCallback(async () => {
    if (!enabled || capability !== 'available') return null;
    setLoading(true);
    setError(null);
    try {
      const nextPermission = await requestDeviceMediaPermission();
      setPermission(nextPermission);
      if (nextPermission.granted) await loadPage(true);
      return nextPermission;
    } catch (error) {
      console.error('Failed to request device media permissions', error);
      setError('permission');
      return null;
    } finally {
      setLoading(false);
    }
  }, [capability, enabled, loadPage]);

  const refreshPermission = useCallback(async () => {
    if (capability !== 'available') return null;
    setError(null);
    try {
      const nextPermission = await readDeviceMediaPermission();
      setPermission(nextPermission);
      return nextPermission;
    } catch (error) {
      console.error('Failed to refresh device media permissions', error);
      setError('permission');
      return null;
    }
  }, [capability]);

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
  const refresh = useCallback(() => loadPage(true), [loadPage]);
  const loadMore = useCallback(() => loadPage(false), [loadPage]);

  return {
    capability,
    permission,
    items,
    statuses,
    mediaIds,
    loading,
    loadingMore,
    checking,
    checkProgress,
    error,
    hasMore: nextCursor !== null,
    requestPermission,
    changeLimitedSelection,
    refreshPermission,
    refresh,
    loadMore,
    checkBackupStatus: () => runBackupCheck(itemsRef.current, true),
  };
};
