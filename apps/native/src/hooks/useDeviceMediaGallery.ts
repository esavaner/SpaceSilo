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
import { loadDeviceMediaStatusCache, saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';
import {
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCapability,
  type DeviceMediaCapability,
} from '@/utils/device-media-status';

const LIBRARY_PAGE_SIZE = 40;

type DeviceMediaCheckResult = {
  mediaId?: string;
  receiptId?: string;
  status: DeviceMediaResolvedStatus;
};

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
  syncing?: boolean;
  verificationEpoch?: number;
  verifiedUploadsEpoch?: number;
};

export type DeviceMediaGalleryState = {
  capability: DeviceMediaCapability;
  permission: DeviceMediaPermissionState | null;
  items: DeviceMediaItem[];
  statuses: Record<string, DeviceMediaStatus>;
  mediaIds: Record<string, string | undefined>;
  loading: boolean;
  loadingMore: boolean;
  checkProgress: { current: number; total: number } | null;
  error: 'load' | 'permission' | 'check' | null;
  hasMore: boolean;
  requestPermission: () => Promise<DeviceMediaPermissionState | null>;
  changeLimitedSelection: () => Promise<void>;
  refreshPermission: () => Promise<DeviceMediaPermissionState | null>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
};

export const useDeviceMediaGallery = ({
  enabled,
  server,
  syncing = false,
  verificationEpoch = 0,
  verifiedUploadsEpoch = 0,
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
    async (targetItems: DeviceMediaItem[], reset = false) => {
      const statusUpdates: Record<string, DeviceMediaStatus> = {};
      const idUpdates: Record<string, string | undefined> = {};
      const operation = checkOperationRef.current;
      const cachedResults = serverContextKey
        ? await loadDeviceMediaStatusCache(serverId, accountId, targetItems).catch((error) => {
            console.error('Failed to load device media ledger status', error);
            if (serverContextRef.current === serverContextKey) setError('check');
            return null;
          })
        : null;
      if (serverContextRef.current !== serverContextKey || operation !== checkOperationRef.current) return;
      const currentItems = new Set(itemsRef.current);
      for (const item of targetItems) {
        if (!currentItems.has(item)) continue;
        const stored = cachedResults?.get(item.id);
        const cached = stored && (syncingRef.current || stored.lastVerifiedAt >= verificationEpochRef.current);
        statusUpdates[item.id] = cached
          ? stored.status
          : stored
            ? 'checking'
            : getInitialDeviceMediaStatus(item.availability === 'available');
        idUpdates[item.id] = stored?.mediaId ?? undefined;
      }
      const replace =
        reset && targetItems.length === currentItems.size && targetItems.every((item) => currentItems.has(item));
      setStatuses((current) => {
        const next = replace ? statusUpdates : { ...current, ...statusUpdates };
        statusesRef.current = next;
        return next;
      });
      setMediaIds((current) => {
        const next = replace ? {} : { ...current };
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
    async (
      results: Record<string, DeviceMediaCheckResult>,
      resolvedItems: Map<string, DeviceMediaItem>,
      unverifiedIds: ReadonlySet<string>
    ) => {
      if (!serverContextKey || !server) return;
      const [serverId, currentAccountId] = serverContextKey.split('\0');
      const statusUpdates: Record<string, DeviceMediaStatus> = {};
      const idUpdates: Record<string, string | undefined> = {};
      const originalItems = new Map(itemsRef.current.map((item) => [item.id, item]));
      const records: Array<DeviceMediaCheckResult & { item: DeviceMediaItem }> = [];

      for (const [localId, result] of Object.entries(results)) {
        const original = originalItems.get(localId);
        const resolved = resolvedItems.get(localId) ?? original;
        statusUpdates[localId] = result.status;
        idUpdates[localId] = result.mediaId;
        if (resolved && !unverifiedIds.has(localId)) records.push({ ...result, item: resolved });
      }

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
      await saveDeviceMediaStatusCache(serverId, currentAccountId, records).catch((error) => {
        console.error('Failed to save device media ledger status', error);
        if (serverContextRef.current === serverContextKey) setError('check');
      });
    },
    [applyStatuses, server, serverContextKey]
  );

  const runBackupCheck = useCallback(
    async (targetItems: DeviceMediaItem[]) => {
      if (checkingRef.current || !server || !serverContextKey) return;
      const eligible = targetItems
        .filter(
          (item) =>
            item.availability === 'available' && ['unchecked', 'checking'].includes(statusesRef.current[item.id])
        )
        .slice(0, LIBRARY_PAGE_SIZE);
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
        const unverifiedIds = new Set<string>();
        const requests: Array<{ localId: string; asset: DeviceMediaAssetCheckRequest }> = [];
        const hashedItems = await hashDeviceMediaItems(eligible, {
          shouldContinue: () => operation === checkOperationRef.current,
          onProgress: (current) => setCheckProgress({ current, total: eligible.length }),
        });

        for (let index = 0; index < eligible.length; index += 1) {
          const item = eligible[index];
          const hashed = hashedItems[index];
          if (operation !== checkOperationRef.current) return;
          if (!hashed?.complete) {
            results[item.id] = { status: 'unknown' };
            unverifiedIds.add(item.id);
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
            unverifiedIds.add(item.id);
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
                ...(result?.receiptId ? { receiptId: result.receiptId } : {}),
              };
            }
          } catch (error) {
            if (operation !== checkOperationRef.current) return;
            console.warn('Failed to check device media backup status', error);
            for (const { localId } of batch) {
              results[localId] = { status: 'unknown' };
              unverifiedIds.add(localId);
            }
            setError('check');
          }
        }

        if (operation === checkOperationRef.current) {
          await applyCheckedResults(results, resolvedItems, unverifiedIds);
        }
      } catch (error) {
        if (operation === checkOperationRef.current) {
          console.error('Failed to verify device media backup status', error);
          await applyCheckedResults(
            Object.fromEntries(eligible.map((item) => [item.id, { status: 'unknown' as const }])),
            new Map(),
            new Set(eligible.map((item) => item.id))
          );
          setError('check');
        }
      } finally {
        if (operation === checkOperationRef.current) {
          checkingRef.current = false;
          setChecking(false);
          setCheckProgress(null);
        }
      }
    },
    [applyCheckedResults, applyStatuses, server, serverContextKey]
  );

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (!enabled || capability !== 'available') return;
      if (!reset) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = ++operationRef.current;
      if (reset) {
        checkOperationRef.current += 1;
        checkingRef.current = false;
        setChecking(false);
        setCheckProgress(null);
      }
      setError(null);
      if (reset) setLoading(true);
      else setLoadingMore(true);

      try {
        const page = await listDeviceMediaPage({
          scope: 'camera-roll',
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
            await applyStoredResults([], true);
          }
          return;
        }

        const nextItems = reset ? page.items : appendDeviceMediaItems(itemsRef.current, page.items);
        itemsRef.current = nextItems;
        setItems(nextItems);
        await applyStoredResults(page.items, reset);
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
    checkOperationRef.current += 1;
    checkingRef.current = false;
    setChecking(false);
    setCheckProgress(null);
    applyStatuses({}, true);
    setMediaIds({});
  }, [applyStatuses, serverContextKey]);

  useEffect(() => {
    if (!syncing) return;
    checkOperationRef.current += 1;
    checkingRef.current = false;
    setChecking(false);
    setCheckProgress(null);
  }, [syncing]);

  useEffect(() => {
    let canceled = false;
    setCacheReady(false);
    void applyStoredResults(itemsRef.current, true).then(() => {
      if (!canceled) setCacheReady(true);
    });
    return () => {
      canceled = true;
    };
  }, [applyStoredResults, syncing, verificationEpoch, verifiedUploadsEpoch]);

  useEffect(() => {
    if (!enabled || capability !== 'available') {
      operationRef.current += 1;
      checkOperationRef.current += 1;
      setLoading(false);
      setLoadingMore(false);
      setChecking(false);
      setCheckProgress(null);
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
      checkOperationRef.current += 1;
      unsubscribe();
      appState.remove();
    };
  }, [capability, enabled, loadPage]);

  useEffect(() => {
    if (
      !enabled ||
      capability !== 'available' ||
      !cacheReady ||
      !serverContextKey ||
      loading ||
      loadingMore ||
      syncing ||
      checking ||
      !permission?.granted ||
      !server
    ) {
      return;
    }
    void runBackupCheck(items);
  }, [
    cacheReady,
    capability,
    checking,
    enabled,
    items,
    loading,
    loadingMore,
    permission?.granted,
    runBackupCheck,
    server,
    serverContextKey,
    syncing,
  ]);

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
    checkProgress,
    error,
    hasMore: nextCursor !== null,
    requestPermission,
    changeLimitedSelection,
    refreshPermission,
    refresh,
    loadMore,
  };
};
