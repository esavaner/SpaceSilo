import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { DeviceMediaStatus, DeviceMediaResolvedStatus } from '@repo/shared/common';
import { ClientStatus } from '@/api/_client';
import { subscribeDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { invalidateEditedComponents } from '@/lib/device-media-store';
import {
  createGalleryVerification,
  findGalleryReservations,
  restoreGalleryPairs,
  type GalleryEvidence,
  type GalleryReservation,
} from '@/lib/device-media-gallery';
import {
  appendDeviceMediaItems,
  listDeviceMediaPage,
  openLimitedDeviceMediaPicker,
  subscribeDeviceMediaLibrary,
  type DeviceMediaItem,
  type DeviceMediaPage,
  type DeviceMediaPermissionState,
} from '@/lib/device-media-library';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS } from '@/utils/device-media-status-cache';
import { resolveDeviceMediaCapability, type DeviceMediaCapability } from '@/utils/device-media-status';

const LIBRARY_PAGE_SIZE = 40;

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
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
  error: 'load' | 'permission' | 'check' | null;
  hasMore: boolean;
  changeLimitedSelection: () => Promise<void>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
};

// Keep answers for the current feed only. A replacement first page (including
// a permission change) starts a new lookup, while appending a page keeps them.
export function useGalleryPairReservations(
  device: DeviceMediaGalleryState,
  server: ServerConnectionWithClient | undefined,
  photos: { id: string; type: string; serverId: string }[]
) {
  const { items, mediaIds, statuses } = device;
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const first = items[0];
  const [cache, setCache] = useState<{
    serverId: string;
    accountId: string;
    first: DeviceMediaItem;
    entries: Map<string, GalleryReservation | null>;
  }>();
  const entries =
    cache?.serverId === serverId && cache.accountId === accountId && cache.first === first ? cache.entries : undefined;
  const canLookUp = Boolean(
    first &&
    photos.length &&
    device.permission?.granted &&
    device.hasMore &&
    !device.loading &&
    !device.offline &&
    server?.client.status === ClientStatus.LOGGED_IN &&
    accountId
  );
  const verified = new Set<string>();
  for (const [id, mediaId] of Object.entries(mediaIds)) {
    if (mediaId && statuses[id] === 'on-server') verified.add(mediaId);
  }
  const reserved = new Set<string>();
  const pending: string[] = [];
  const loaded = canLookUp ? new Set(items.map((item) => item.platformAssetId)) : undefined;
  const now = Date.now();
  for (const { id, type, serverId: source } of photos) {
    if (type !== 'photo' || source !== serverId) continue;
    if (verified.has(id)) {
      reserved.add(id);
      continue;
    }
    if (!loaded) continue;
    const match = entries?.get(id);
    if (match === undefined) {
      pending.push(id);
    } else if (
      match &&
      !loaded.has(match.assetId) &&
      match.lastVerifiedAt <= now &&
      now - match.lastVerifiedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
    ) {
      reserved.add(id);
    }
  }
  // Hold unseen server IDs for one local lookup without letting them advance
  // the date boundary until we know they have a Camera Roll counterpart.
  const pairedServerCount = reserved.size;
  for (const id of pending) reserved.add(id);
  const pendingKey = pending.length ? JSON.stringify(pending) : '';
  useEffect(() => {
    if (!canLookUp) return;
    let active = true;
    const changed = new Set<string>();
    const unsubscribe = subscribeDeviceMediaStatuses({ serverId, accountId }, (ids) => {
      if (pendingKey) for (const id of ids) changed.add(id);
      const invalidated = new Set(ids);
      setCache((current) => {
        if (!current || current.serverId !== serverId || current.accountId !== accountId) return current;
        const expired = [...current.entries].filter(([, match]) => match && invalidated.has(match.assetId));
        if (!expired.length) return current;
        const next = new Map(current.entries);
        for (const [id] of expired) next.delete(id);
        return { ...current, entries: next };
      });
    });
    if (!pendingKey) return unsubscribe;
    const ids: string[] = JSON.parse(pendingKey);
    const loaded = new Set(items.map((item) => item.platformAssetId));
    void getDeviceMediaInstallationId()
      .then((installationId) => findGalleryReservations({ serverId, accountId, installationId }, ids, loaded))
      .catch(() => undefined)
      .then((matches) => {
        if (!active) return;
        const next = new Map(entries);
        for (const id of ids) {
          const match = matches?.get(id);
          if (!match || !changed.has(match.assetId)) next.set(id, match ?? null);
        }
        setCache({ serverId, accountId, first, entries: next });
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accountId, canLookUp, entries, first, items, pendingKey, serverId]);
  return { reserved, pairedServerCount, pending: pending.length > 0 };
}

export const useDeviceMediaGallery = ({ enabled, server }: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const client = server?.client;
  const signedIn = client?.status === ClientStatus.LOGGED_IN;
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
  const [loading, setLoading] = useState(enabled && capability === 'available');
  const [loadingMore, setLoadingMore] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [error, setError] = useState<'load' | 'permission' | 'check' | null>(null);
  const operationRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const itemsRef = useRef<DeviceMediaItem[]>([]);
  const lastPage = useRef<DeviceMediaPage | null>(null);
  const itemIdsByAsset = useRef(new Map<string, string>());
  const nextCursorRef = useRef<string | null>(null);
  const companions = useRef<DeviceMediaPage['companions']>(undefined);
  const verifier = useRef<ReturnType<typeof createGalleryVerification> | null>(null);
  const sessionRef = useRef<Promise<ReturnType<typeof createGalleryVerification> | void> | null>(null);
  const force = useRef(new Set<string>());
  const pageChanges = useRef<Set<string> | null>(null);
  useEffect(() => {
    force.current.clear();
  }, [serverContextKey]);
  const onVisibleDeviceIds = useCallback((ids: string[]) => {
    setVisibleIds((current) =>
      current.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids
    );
  }, []);

  const loadPage = useCallback(
    async (reset: boolean, updates?: string[], resume?: DeviceMediaPage | null) => {
      if (!enabled || capability !== 'available') return;
      if (!reset) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = ++operationRef.current;
      if (reset) {
        lastPage.current = null;
        loadMoreInFlightRef.current = false;
        verifier.current?.update([]);
        nextCursorRef.current = null;
        companions.current = undefined;
      }
      setInterrupted(false);
      setError(null);
      if (reset) setLoading(true);
      else setLoadingMore(true);

      try {
        if (updates?.length && serverId && accountId) {
          const updated = new Set(updates);
          const owners = itemsRef.current.filter((item) =>
            item.components.some((part) => updated.has(part.platformAssetId))
          );
          for (const item of owners) force.current.add(item.id);
          try {
            await invalidateEditedComponents(
              serverId,
              accountId,
              updates,
              owners.map((item) => item.platformAssetId)
            );
          } catch {
            // Keep browsing available if the local ledger fails. Visible owners still require verification.
            if (operation === operationRef.current) setError('check');
          }
          if (operation !== operationRef.current) return;
        }
        const page =
          resume ??
          (await listDeviceMediaPage({
            scope: 'camera-roll',
            cursor: reset ? undefined : (nextCursorRef.current ?? undefined),
            limit: LIBRARY_PAGE_SIZE,
            companions: companions.current,
            shouldContinue: () => operation === operationRef.current,
            resolveDetails: false,
          }));
        if (operation !== operationRef.current) return;

        // Keep the chronological boundary and retry the same cursor on refresh.
        if (
          !reset &&
          page.permission.granted &&
          (page.error === 'enumeration-failed' || page.nextCursor === nextCursorRef.current)
        ) {
          setPermission(page.permission);
          setInterrupted(true);
          return;
        }

        const nextItems =
          reset || !page.permission.granted ? page.items : appendDeviceMediaItems(itemsRef.current, page.items);
        const added = reset ? nextItems : nextItems.slice(itemsRef.current.length);
        // Publish phone pixels before any SQLite, file size or PhotoKit detail reads.
        // While restoring, the mixed feed holds the server rows, never the phone rows.
        setPermission(page.permission);
        setNextCursor(page.nextCursor);
        nextCursorRef.current = page.nextCursor;
        companions.current = page.companions;
        if (page.error === 'enumeration-failed') {
          setError('load');
          itemsRef.current = [];
          itemIdsByAsset.current.clear();
          setItems([]);
          setBadges({ target: null, entries: {} });
          return;
        }
        if (reset || !page.permission.granted) {
          itemIdsByAsset.current.clear();
          setBadges({ target: null, entries: {} });
        }
        for (const item of added) itemIdsByAsset.current.set(item.platformAssetId, item.id);
        itemsRef.current = nextItems;
        lastPage.current = { ...page, items: nextItems };
        setItems(nextItems);
        const pairs: Record<string, GalleryEvidence> = {};
        if (signedIn && serverContextKey && added.length) {
          const changed = new Set<string>();
          pageChanges.current = changed;
          try {
            const installationId = await getDeviceMediaInstallationId();
            for (let offset = 0; offset < added.length; offset += LIBRARY_PAGE_SIZE) {
              if (operation !== operationRef.current) return;
              Object.assign(
                pairs,
                await restoreGalleryPairs(
                  { serverId, accountId, installationId },
                  added.slice(offset, offset + LIBRARY_PAGE_SIZE),
                  (item) =>
                    operation === operationRef.current &&
                    !force.current.has(item.id) &&
                    !changed.has(item.platformAssetId)
                )
              );
            }
            for (const item of added) if (changed.has(item.platformAssetId)) delete pairs[item.id];
          } catch {
            // A ledger failure must not block browsing. Visible jobs retry normally.
          } finally {
            if (pageChanges.current === changed) pageChanges.current = null;
          }
          if (operation !== operationRef.current) return;
        }

        setBadges((current) => ({
          target: serverContextKey,
          entries:
            reset || !page.permission.granted || current.target !== serverContextKey
              ? pairs
              : { ...current.entries, ...pairs },
        }));
      } catch (error) {
        if (operation === operationRef.current) {
          if (!reset) setInterrupted(true);
          console.error('Failed to read device media permissions', error);
          setError('permission');
        }
      } finally {
        if (operation === operationRef.current) {
          loadMoreInFlightRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [accountId, capability, enabled, serverContextKey, serverId, signedIn]
  );

  useEffect(() => {
    if (!enabled || capability !== 'available') {
      lastPage.current = null;
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    // Connecting must not collapse a phone timeline the user already paged through.
    // Only resume a complete window. A grant/library change re-enumerates.
    void loadPage(true, undefined, loadMoreInFlightRef.current ? null : lastPage.current);
    const unsubscribe = subscribeDeviceMediaLibrary(({ updatedAssetIds }) => {
      void loadPage(true, updatedAssetIds);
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

  useEffect(() => {
    if (!enabled || !serverContextKey) return;
    return subscribeDeviceMediaStatuses({ serverId, accountId }, (ids) => {
      // Visible jobs read the winning row without first splitting a still-valid pair.
      // Offscreen pairs have no job, so drop their old evidence without starting one.
      const session = verifier.current;
      const detached: string[] = [];
      for (const assetId of ids) {
        pageChanges.current?.add(assetId);
        const id = itemIdsByAsset.current.get(assetId);
        if (id && !session?.has(id)) detached.push(id);
      }
      if (detached.length) {
        setBadges((current) => {
          if (current.target !== serverContextKey || !detached.some((id) => current.entries[id])) return current;
          const entries = { ...current.entries };
          for (const id of detached) delete entries[id];
          return { ...current, entries };
        });
      }
      void session?.reload(ids).catch(() => {
        if (session === verifier.current) setError('check');
      });
    });
  }, [accountId, enabled, serverContextKey, serverId]);

  const canCheck = enabled && foreground && !loading && capability === 'available' && permission?.granted;
  useEffect(() => {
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
          (updates) => {
            if (!active()) return;
            setBadges((current) => {
              const entries = current.target === serverContextKey ? current.entries : {};
              if (
                Object.entries(updates).every(([id, next]) => {
                  const old = entries[id];
                  return (
                    old?.status === next.status &&
                    old.mediaId === next.mediaId &&
                    old.previous === next.previous &&
                    old.verifiedAt === next.verifiedAt
                  );
                })
              )
                return current;
              return { target: serverContextKey, entries: { ...entries, ...updates } };
            });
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
    if (interrupted) return loadPage(false);
    if (!items.length || !permission?.granted) return loadPage(true);
    setError(null);
    const ids = new Set(visibleIds);
    verifier.current?.update(
      items.filter((item) => ids.has(item.id)),
      'refresh'
    );
  }, [interrupted, items, loadPage, permission?.granted, visibleIds]);
  const loadMore = useCallback(() => loadPage(false), [loadPage]);

  const statuses: Record<string, DeviceMediaStatus> = {};
  const mediaIds: Record<string, string | undefined> = {};
  const previous: Record<string, DeviceMediaResolvedStatus | undefined> = {};
  if (badges.target === serverContextKey && permission?.granted) {
    const now = Date.now();
    const canReachTarget = signedIn && online !== false;
    for (const [id, evidence] of Object.entries(badges.entries)) {
      if (
        evidence.verifiedAt !== undefined &&
        (!canReachTarget ||
          evidence.verifiedAt > now ||
          now - evidence.verifiedAt >= DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS)
      ) {
        statuses[id] = canReachTarget ? 'unchecked' : 'stale';
        continue;
      }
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
    items: permission?.granted ? items : [],
    statuses,
    mediaIds,
    loading,
    loadingMore,
    offline: online === false,
    error: interrupted ? 'load' : error,
    hasMore: nextCursor !== null,
    changeLimitedSelection,
    refresh,
    loadMore,
  };
};
