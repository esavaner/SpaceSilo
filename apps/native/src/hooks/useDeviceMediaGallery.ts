import Constants from 'expo-constants';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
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
  restoring: ReadonlySet<string>;
  revision: number;
  statuses: Record<string, DeviceMediaStatus>;
  mediaIds: Record<string, string | undefined>;
  moves: Record<string, GalleryEvidence['movedTo']>;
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

// A stalled provider must not hide a whole server page. For a plausible
// name, also allow a short check after the local lookup finishes.
const LOOKUP_MS = 300;
const CHECK_MS = 450;

type Lookup = {
  batch: { deadline: number };
  checkUntil?: number;
  pending: boolean;
  assetId?: string;
  match?: GalleryReservation;
};

export function useGalleryPairReservations(
  device: DeviceMediaGalleryState,
  server: ServerConnectionWithClient | undefined,
  photos: { id: string; type: string; serverId: string; name?: string; groupId?: string; contentVersion?: string }[],
  personalGroupId?: string
) {
  const { items, mediaIds, statuses, permission, revision } = device;
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const enabled =
    !!accountId &&
    server?.client.status === ClientStatus.LOGGED_IN &&
    permission?.granted !== false &&
    permission?.status !== 'limited' &&
    !!(items.length || device.loading || device.hasMore);
  const first = items[0];
  const scope = useMemo(() => ({ serverId, accountId, first, enabled }), [serverId, accountId, first, enabled]);
  const [cache, setCache] = useState<{ scope: typeof scope; entries: Map<string, Lookup> }>();
  const entries = cache?.scope === scope ? cache.entries : undefined;
  const loaded = useMemo(() => new Set(items.map((item) => item.platformAssetId)), [items]);
  const names = new Set<string>();
  const verified = new Set<string>();
  for (const item of items) {
    const status = statuses[item.id];
    const mediaId = mediaIds[item.id];
    if (mediaId) verified.add(mediaId);
    else if ((!status || status === 'unchecked' || status === 'checking') && item.availability === 'available')
      names.add(item.filename.toLowerCase());
  }
  const now = Date.now();
  const reserved = new Set<string>();
  const pending: string[] = [];
  let wakeAt = Infinity;
  let waiting = false;
  for (const { id, type, serverId: source, name, groupId, contentVersion } of photos) {
    if (!enabled || type !== 'photo' || source !== serverId) continue;
    if (verified.has(id)) {
      reserved.add(id);
      continue;
    }
    const lookup = entries?.get(id);
    const plausible = (!personalGroupId || groupId === personalGroupId) && name && names.has(name.toLowerCase());
    if (!lookup) {
      // With the full roll restored there cannot be an off-page match.
      if (!plausible && !device.hasMore && !device.loading && !device.restoring?.size) continue;
      pending.push(id);
      reserved.add(id);
      continue;
    }
    const { match, batch, assetId } = lookup;
    if (match?.movedGroupId && (groupId !== match.movedGroupId || contentVersion !== match.movedVersion)) continue;
    if (
      match &&
      !loaded.has(match.assetId) &&
      device.hasMore &&
      match.lastVerifiedAt <= now &&
      now - match.lastVerifiedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
    ) {
      reserved.add(id);
      wakeAt = Math.min(wakeAt, match.lastVerifiedAt + DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
      continue;
    }
    // A confirmed off-page reservation hands off directly to the real page.
    // Do not expose a server-only tile between enumeration and restoration.
    const restoring = assetId && device.restoring?.has(assetId);
    if (restoring && match) {
      reserved.add(id);
      continue;
    }
    const deadline = plausible ? (lookup.checkUntil ?? batch.deadline) : batch.deadline;
    if (now < deadline && (lookup.pending || restoring || plausible)) {
      waiting = true;
      reserved.add(id);
      wakeAt = Math.min(wakeAt, deadline);
    }
  }

  const [, wake] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!Number.isFinite(wakeAt)) return;
    const timer = setTimeout(wake, Math.max(0, wakeAt - Date.now()));
    return () => clearTimeout(timer);
  }, [wakeAt]);

  // Appending either timeline must not cancel an in-flight batch or extend
  // its deadline. Ignore results from obsolete accounts and library snapshots.
  const active = useRef<typeof scope | undefined>(scope);
  useEffect(() => {
    // Recheck off-page membership on refresh without hiding settled remote rows.
    setCache((current) => {
      if (!current) return current;
      const entries = new Map([...current.entries].filter(([, entry]) => !entry.match && !entry.pending));
      return entries.size === current.entries.size ? current : { ...current, entries };
    });
  }, [revision]);
  useEffect(() => {
    active.current = scope;
    if (!enabled) return;
    const unsubscribe = subscribeDeviceMediaStatuses(scope, (ids) => {
      const changed = new Set(ids);
      setCache((current) => {
        if (current?.scope !== scope) return current;
        const next = new Map(current.entries);
        for (const [id, entry] of next) {
          if (entry.assetId ? changed.has(entry.assetId) : entry.pending) next.delete(id);
        }
        return next.size === current.entries.size ? current : { scope, entries: next };
      });
    });
    return () => {
      unsubscribe();
      active.current = undefined;
    };
  }, [scope, enabled]);

  useEffect(() => {
    if (!pending.length) return;
    const batch = { deadline: Date.now() + LOOKUP_MS };
    const publish = (update?: (id: string, entry: Lookup) => Lookup) => {
      if (active.current !== scope) return;
      setCache((current) => {
        const next = new Map(current?.scope === scope ? current.entries : undefined);
        for (const id of pending) {
          const previous = next.get(id);
          if (!update) next.set(id, { batch, pending: true });
          else if (previous?.batch === batch) next.set(id, update(id, previous));
        }
        return { scope, entries: next };
      });
    };
    publish();
    if (!permission?.granted) return;
    void getDeviceMediaInstallationId()
      .then((installationId) =>
        findGalleryReservations({ serverId, accountId, installationId }, pending, loaded, (candidates) => {
          const now = Date.now();
          // A late answer may confirm a pair, but never hide a released guess again.
          const checkUntil = now < batch.deadline ? now + CHECK_MS : batch.deadline;
          publish((id, entry) => ({
            ...entry,
            assetId: candidates.get(id),
            pending: candidates.has(id),
            checkUntil,
          }));
        })
      )
      .catch(() => undefined)
      .then((matches) => publish((id, entry) => ({ ...entry, pending: false, match: matches?.get(id) })));
  });
  return { reserved, pending: pending.length > 0 || waiting };
}

export const useDeviceMediaGallery = ({ enabled, server }: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const client = server?.client;
  const signedIn = client?.status === ClientStatus.LOGGED_IN;
  const serverContextKey = serverId && accountId ? `${serverId}\0${accountId}` : null;
  const [permission, setPermission] = useState<DeviceMediaPermissionState | null>(null);
  const [revision, refreshMembership] = useReducer((current: number) => current + 1, 0);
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
  const [restoring, setRestoring] = useState(new Set<string>());
  const pendingRestores = useRef(new Set<string>());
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
      const operation = reset ? ++operationRef.current : operationRef.current;
      if (reset) {
        pendingRestores.current.clear();
        setRestoring(new Set());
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
          pendingRestores.current.clear();
          setRestoring(new Set());
          itemIdsByAsset.current.clear();
          setBadges({ target: null, entries: {} });
        }
        for (const item of added) itemIdsByAsset.current.set(item.platformAssetId, item.id);
        itemsRef.current = nextItems;
        lastPage.current = { ...page, items: nextItems };
        setItems(nextItems);
        if (signedIn && serverContextKey && added.length) {
          // Neither a slow provider nor a verification job owns the next page cursor.
          const pending = pendingRestores.current;
          for (const item of added) pending.add(item.platformAssetId);
          setRestoring(new Set(pending));
          const active = (item: DeviceMediaItem) =>
            operation === operationRef.current && pending.has(item.platformAssetId) && !force.current.has(item.id);
          const publish = (pairs: Record<string, GalleryEvidence>) => {
            if (!Object.keys(pairs).length) return;
            setBadges((current) => ({
              target: serverContextKey,
              entries: current.target === serverContextKey ? { ...pairs, ...current.entries } : pairs,
            }));
          };
          const restore = async () => {
            for (let offset = 0; offset < added.length; offset += LIBRARY_PAGE_SIZE) {
              const batch = added.slice(offset, offset + LIBRARY_PAGE_SIZE);
              let pairs: Record<string, GalleryEvidence> = {};
              try {
                const installationId = await getDeviceMediaInstallationId();
                if (operation !== operationRef.current) return;
                pairs = await restoreGalleryPairs({ serverId, accountId, installationId }, batch, active, publish);
              } catch {
                // Visible jobs retry independently of the page lookup.
              }
              if (operation !== operationRef.current) return;
              for (const item of batch) {
                if (!active(item)) delete pairs[item.id];
                pending.delete(item.platformAssetId);
              }
              setRestoring(new Set(pending));
              publish(pairs);
            }
          };
          void restore();
        }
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
        pendingRestores.current.delete(assetId);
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
                    old.movedTo?.mediaId === next.movedTo?.mediaId &&
                    old.movedTo?.groupId === next.movedTo?.groupId &&
                    old.movedTo?.contentVersion === next.movedTo?.contentVersion &&
                    old.previous === next.previous &&
                    old.verifiedAt === next.verifiedAt
                  );
                })
              )
                return current;
              const next = { ...entries, ...updates };
              for (const [id, update] of Object.entries(updates)) {
                const old = entries[id];
                // A failed refresh changes the badge, not a still-fresh local identity.
                if (update.status === 'stale' && update.previous === 'on-server' && old?.mediaId) {
                  next[id] = { ...update, mediaId: old.mediaId, verifiedAt: old.verifiedAt };
                }
              }
              return { target: serverContextKey, entries: next };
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
    refreshMembership();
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
  const moves: DeviceMediaGalleryState['moves'] = {};
  const previous: Record<string, DeviceMediaResolvedStatus | undefined> = {};
  if (badges.target === serverContextKey && permission?.granted) {
    const now = Date.now();
    const canReachTarget = signedIn && online !== false;
    for (const [id, evidence] of Object.entries(badges.entries)) {
      if (
        evidence.verifiedAt !== undefined &&
        (evidence.verifiedAt > now || now - evidence.verifiedAt >= DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS)
      ) {
        statuses[id] = canReachTarget ? 'unchecked' : 'stale';
        continue;
      }
      statuses[id] = !canReachTarget && evidence.verifiedAt !== undefined ? 'stale' : evidence.status;
      mediaIds[id] = evidence.mediaId;
      if (canReachTarget && evidence.movedTo) moves[id] = evidence.movedTo;
      previous[id] = evidence.previous;
    }
  }

  return {
    onVisibleDeviceIds,
    previous,
    capability,
    permission,
    restoring,
    revision,
    items: permission?.granted ? items : [],
    statuses,
    mediaIds,
    moves,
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
