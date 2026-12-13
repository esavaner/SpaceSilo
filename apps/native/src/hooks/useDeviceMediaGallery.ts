import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { DeviceMediaStatus, DeviceMediaResolvedStatus } from '@repo/shared/common';
import { ClientStatus } from '@/api/_client';
import { createGalleryVerification, type GalleryEvidence } from '@/lib/device-media-gallery';
import {
  appendDeviceMediaItems,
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
import { resolveDeviceMediaCapability, type DeviceMediaCapability } from '@/utils/device-media-status';

const LIBRARY_PAGE_SIZE = 40;

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
  verifiedUploadsEpoch?: number;
};

export type DeviceMediaGalleryState = {
  capability: DeviceMediaCapability;
  permission: DeviceMediaPermissionState | null;
  items: DeviceMediaItem[];
  statuses: Record<string, DeviceMediaStatus>;
  mediaIds: Record<string, string | undefined>;
  previous: Record<string, DeviceMediaResolvedStatus | undefined>;
  onVisibleDeviceIds: (ids: string[]) => void;
  loading: boolean;
  loadingMore: boolean;
  offline: boolean;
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
  verifiedUploadsEpoch = 0,
}: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const serverContextKey = serverId && accountId ? `${serverId}\0${accountId}` : null;
  const [permission, setPermission] = useState<DeviceMediaPermissionState | null>(null);
  const [items, setItems] = useState<DeviceMediaItem[]>([]);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [badges, setBadges] = useState<{ target: string | null; entries: Record<string, GalleryEvidence> }>({
    target: null,
    entries: {},
  });
  const [online, setOnline] = useState<boolean | null>(null);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<'load' | 'permission' | 'check' | null>(null);
  const operationRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const itemsRef = useRef<DeviceMediaItem[]>([]);
  const nextCursorRef = useRef<string | null>(null);
  const verifier = useRef<ReturnType<typeof createGalleryVerification> | null>(null);
  const sessionRef = useRef<Promise<ReturnType<typeof createGalleryVerification> | void> | null>(null);
  const force = useRef(new Set<string>());
  useEffect(() => {
    force.current.clear();
  }, [serverContextKey]);
  const onVisibleDeviceIds = useCallback((ids: string[]) => {
    setVisibleIds((current) =>
      current.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids
    );
  }, []);

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (!enabled || capability !== 'available') return;
      if (!reset) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = ++operationRef.current;
      if (reset) {
        verifier.current?.update([]);
        nextCursorRef.current = null;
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
            setBadges({ target: null, entries: {} });
          }
          return;
        }

        const nextItems = reset ? page.items : appendDeviceMediaItems(itemsRef.current, page.items);
        itemsRef.current = nextItems;
        setItems(nextItems);
        if (reset) setBadges({ target: null, entries: {} });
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
    [capability, enabled]
  );

  useEffect(() => {
    if (!enabled || capability !== 'available') {
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    void loadPage(true);
    const unsubscribe = subscribeDeviceMediaLibrary(({ updatedAssetIds }) => {
      const updated = new Set(updatedAssetIds);
      for (const item of itemsRef.current) {
        if (item.components.some((component) => updated.has(component.platformAssetId))) force.current.add(item.id);
      }
      void loadPage(true);
    });
    const appState = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'active') void loadPage(true);
    });
    setForeground(AppState.currentState !== 'background');
    // A LAN server can be reachable even without public Internet access.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const network = require('expo-network') as typeof import('expo-network');
    let live = true;
    let receivedUpdate = false;
    const subscription = network.addNetworkStateListener((state) => {
      receivedUpdate = true;
      if (live) setOnline(state.isConnected !== false);
    });
    void network
      .getNetworkStateAsync()
      .then((state) => {
        if (live && !receivedUpdate) setOnline(state.isConnected !== false);
      })
      .catch(() => {
        if (live && !receivedUpdate) setOnline(true);
      });
    return () => {
      live = false;
      operationRef.current++;
      unsubscribe();
      appState.remove();
      subscription.remove();
    };
  }, [capability, enabled, loadPage]);

  const client = server?.client;
  const signedIn = client?.status === ClientStatus.LOGGED_IN;
  const canCheck = enabled && foreground && !loading && capability === 'available' && permission?.granted;
  useEffect(() => {
    setCheckProgress(null);
    if (!canCheck || !serverContextKey || !client || online === null) return;
    setError((current) => (current === 'check' ? null : current));
    let live = true;
    const active = () => live && client.account?.id === accountId;
    const failed = () => {
      if (active()) setError('check');
    };
    const session = getDeviceMediaInstallationId()
      .then((installationId) => {
        if (!active()) return;
        const check: typeof client.gallery.checkDeviceMedia = (request) => {
          if (!active() || client.status !== ClientStatus.LOGGED_IN) throw new Error('Inactive Gallery');
          return client.gallery.checkDeviceMedia(request);
        };
        verifier.current = createGalleryVerification(
          { serverId, accountId, installationId, check },
          online && signedIn,
          (updates, progress) => {
            if (!active()) return;
            setCheckProgress(progress);
            if (!Object.keys(updates).length) return;
            setBadges((current) => ({
              target: serverContextKey,
              entries: { ...(current.target === serverContextKey ? current.entries : {}), ...updates },
            }));
          },
          (ids) => {
            if (!active()) return;
            for (const id of ids) force.current.add(id);
            failed();
          }
        );
        return verifier.current;
      })
      .catch(failed);
    sessionRef.current = session;
    return () => {
      live = false;
      verifier.current?.update([]);
      verifier.current = null;
      sessionRef.current = null;
    };
  }, [accountId, canCheck, client, online, serverContextKey, serverId, signedIn]);

  useEffect(() => {
    if (!canCheck) return;
    let live = true;
    void sessionRef.current?.then((session) => {
      if (!live || !session) return;
      const byId = new Map(items.map((item) => [item.id, item]));
      const visible = visibleIds.flatMap((id) => byId.get(id) ?? []);
      session.update(visible, force.current);
      if (online && signedIn) for (const item of visible) force.current.delete(item.id);
    });
    return () => {
      live = false;
    };
  }, [canCheck, client, items, online, serverContextKey, signedIn, visibleIds]);

  useEffect(() => {
    const current = verifier.current;
    void current?.reload().catch(() => {
      if (verifier.current === current) setError('check');
    });
  }, [verifiedUploadsEpoch]);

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
  const refresh = useCallback(async () => {
    if (!items.length || !permission?.granted) return loadPage(true);
    setError(null);
    const ids = new Set(visibleIds);
    verifier.current?.update(
      items.filter((item) => ids.has(item.id)),
      ids
    );
  }, [items, loadPage, permission?.granted, visibleIds]);
  const loadMore = useCallback(() => loadPage(false), [loadPage]);

  const statuses: Record<string, DeviceMediaStatus> = {};
  const mediaIds: Record<string, string | undefined> = {};
  const previous: Record<string, DeviceMediaResolvedStatus | undefined> = {};
  if (badges.target === serverContextKey && permission?.granted) {
    for (const [id, evidence] of Object.entries(badges.entries)) {
      statuses[id] = evidence.status;
      mediaIds[id] = evidence.mediaId;
      previous[id] = evidence.previous;
    }
  }

  return {
    onVisibleDeviceIds,
    previous,
    capability,
    permission,
    items,
    statuses,
    mediaIds,
    loading,
    loadingMore,
    offline: online === false,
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
