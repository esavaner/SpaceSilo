import Constants from 'expo-constants';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { DeviceMediaStatus, DeviceMediaResolvedStatus, GalleryImageResponse } from '@repo/shared/common';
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
  cameraRollTimeline,
  type CameraRollPosition,
  listDeviceMediaPage,
  openLimitedDeviceMediaPicker,
  subscribeDeviceMediaLibrary,
  type DeviceMediaItem,
  type DeviceMediaPage,
  type DeviceMediaPermissionState,
} from '@/lib/device-media-library';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS, isRecentVerification } from '@/utils/device-media-status-cache';
import { resolveDeviceMediaCapability, type DeviceMediaCapability } from '@/utils/device-media-status';
import { cameraRollPositions, galleryCandidates, type ServerPosition } from '@/utils/gallery-timeline';

const LIBRARY_PAGE_SIZE = 40;

type UseDeviceMediaGalleryOptions = {
  enabled: boolean;
  server?: ServerConnectionWithClient;
  viewerId?: string;
  wanted?: string[];
  checks?: string[];
};

type DeviceMediaGalleryState = {
  capability: DeviceMediaCapability;
  permission: DeviceMediaPermissionState | null;
  items: DeviceMediaItem[];
  timeline?: CameraRollPosition[];
  indexing: boolean;
  checkUnavailable: boolean;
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

// Only the speculative SQLite lookup has a deadline. An active check
// keeps its server row out of the grid until it returns or fails.
const LOOKUP_MS = 300;

type Lookup = {
  batch: { deadline: number };
  pending: boolean;
  assetId?: string;
  match?: GalleryReservation;
};

export function useGalleryPairReservations(
  device: DeviceMediaGalleryState,
  server: ServerConnectionWithClient | undefined,
  photos: (GalleryImageResponse & { serverId: string })[],
  personalShelfId?: string,
  index?: ServerPosition[]
) {
  const { items, mediaIds, statuses, permission, revision } = device;
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const enabled =
    !!accountId &&
    server?.client.status === ClientStatus.LOGGED_IN &&
    permission?.granted !== false &&
    !!(items.length || device.loading || device.hasMore);
  const first = items[0];
  const scope = useMemo(() => ({ serverId, accountId, first, enabled }), [serverId, accountId, first, enabled]);
  const [cache, setCache] = useState<{ scope: typeof scope; entries: Map<string, Lookup> }>();
  const entries = cache?.scope === scope ? cache.entries : undefined;
  const hydrated = new Map(
    photos.filter((row) => row.serverId === serverId && row.type === 'photo').map((row) => [row.id, row])
  );
  const rows = index ?? photos;
  const loaded = useMemo(() => new Set(items.map((item) => item.platformAssetId)), [items]);
  const members = useMemo(
    () => device.timeline && new Map(device.timeline.map((row) => [row.assetId, row.id])),
    [device.timeline]
  );
  const canCheck = enabled && !device.offline && !device.checkUnavailable && permission?.granted;
  // Hydrated rows are recreated for token rotation and badge updates. Index
  // candidates again only when a possible match or its outcome changed.
  const photoKey = JSON.stringify(
    [...hydrated.values()].map(({ id, name, mainSize, capturedAt, createdAt, shelfId, contentVersion }) => [
      id,
      name,
      mainSize,
      capturedAt ?? createdAt,
      shelfId,
      contentVersion,
    ])
  );
  const statusKey = JSON.stringify(statuses);
  const checks = useMemo(() => {
    const checks = new Map<string, CameraRollPosition[]>();
    if (!canCheck || !rows.length) return checks;
    const candidates = galleryCandidates(device.timeline ?? cameraRollPositions(items), items, statuses);
    for (const row of rows) {
      if (row.type !== 'photo' || row.serverId !== serverId) continue;
      const photo = hydrated.get(row.id);
      const time = 'time' in row ? row.time : +new Date(row.capturedAt ?? row.createdAt);
      const name = !personalShelfId || row.shelfId === personalShelfId ? photo?.name : undefined;
      const possible = candidates(photo?.mainSize ?? row.mainSize, time, name);
      if (possible?.length) checks.set(row.id, possible);
    }
    return checks;
  }, [canCheck, device.timeline, items, index, photoKey, statusKey, personalShelfId, serverId]);

  // A scroll or selection can render the same two indexes many times. Only
  // revisit reservations when the evidence changes or a deadline passes.
  const [tick, wake] = useReducer((value: number) => value + 1, 0);
  const pairKey = JSON.stringify(mediaIds);
  const { reserved, offPage, pending, wakeAt, waiting } = useMemo(() => {
    const verified = new Set<string>();
    for (const id of members?.values() ?? Object.keys(mediaIds)) {
      const mediaId = mediaIds[id];
      if (mediaId) verified.add(mediaId);
    }
    const now = Date.now();
    const reserved = new Set<string>();
    const offPage = new Map<string, string>();
    const pending: string[] = [];
    let wakeAt = Infinity;
    let waiting = false;
    for (const row of rows) {
      const { id, type, serverId: source, shelfId } = row;
      if (!enabled || type !== 'photo' || source !== serverId) continue;
      if (verified.has(id)) {
        reserved.add(id);
        continue;
      }
      const photo = hydrated.get(id);
      if (checks.has(id)) reserved.add(id);
      // The local head can finish before the membership index, or after the
      // server. Neither order should briefly expose the rest of the phone roll.
      if (device.indexing || (device.loading && !items.length)) {
        reserved.add(id);
        waiting = true;
      }
      if (permission?.status === 'limited') continue;
      const lookup = entries?.get(id);
      if (!lookup) {
        // With the full roll restored there cannot be an off-page match.
        if (!device.hasMore && !device.restoring?.size) continue;
        pending.push(id);
        reserved.add(id);
        continue;
      }
      const { match, batch, assetId } = lookup;
      if (match && members && !members.has(match.assetId)) continue;
      if (
        match?.movedShelfId &&
        (shelfId !== match.movedShelfId || (photo && photo.contentVersion !== match.movedVersion))
      )
        continue;
      if (match && !loaded.has(match.assetId) && device.hasMore && isRecentVerification(match.lastVerifiedAt, now)) {
        reserved.add(id);
        offPage.set(match.assetId, id);
        wakeAt = Math.min(wakeAt, match.lastVerifiedAt + DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
        continue;
      }
      // A confirmed off-page reservation hands off directly to the real page.
      // Do not expose a server-only tile between enumeration and restoration.
      const restoring = assetId && device.restoring?.has(assetId);
      if (restoring && match) {
        reserved.add(id);
        offPage.set(match.assetId, id);
        continue;
      }
      const deadline = batch.deadline;
      if (now < deadline && (lookup.pending || restoring)) {
        waiting = true;
        reserved.add(id);
        wakeAt = Math.min(wakeAt, deadline);
      }
    }
    return { reserved, offPage, pending, wakeAt, waiting };
  }, [
    scope,
    entries,
    loaded,
    members,
    index,
    checks,
    photoKey,
    pairKey,
    tick,
    device.indexing,
    device.loading,
    device.hasMore,
    device.restoring,
    device.restoring?.size,
    permission?.status,
  ]);

  useEffect(() => {
    if (!Number.isFinite(wakeAt)) return;
    const timer = setTimeout(wake, Math.max(0, wakeAt - Date.now()));
    return () => clearTimeout(timer);
  }, [wakeAt, tick]);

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
          publish((id, entry) => ({
            ...entry,
            assetId: candidates.get(id),
            pending: candidates.has(id),
          }));
        })
      )
      .catch(() => undefined)
      .then((matches) => publish((id, entry) => ({ ...entry, pending: false, match: matches?.get(id) })));
  });
  return { reserved, checks, offPage, pending: pending.length > 0 || waiting };
}

export const useDeviceMediaGallery = ({
  enabled,
  server,
  viewerId,
  wanted,
  checks,
}: UseDeviceMediaGalleryOptions): DeviceMediaGalleryState => {
  const capability = resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV);
  const serverId = server?.id ?? '';
  const accountId = server?.client.account?.id ?? '';
  const client = server?.client;
  const signedIn = client?.status === ClientStatus.LOGGED_IN;
  const serverContextKey = serverId && accountId ? `${serverId}\0${accountId}` : null;
  const [permission, setPermission] = useState<DeviceMediaPermissionState | null>(null);
  const [revision, refreshMembership] = useReducer((current: number) => current + 1, 0);
  const [items, setItems] = useState<DeviceMediaItem[]>([]);
  const [timeline, setTimeline] = useState<CameraRollPosition[]>();
  const [indexing, setIndexing] = useState(false);
  const [checkUnavailable, setCheckUnavailable] = useState(false);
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
  const viewerIdRef = useRef(viewerId);
  viewerIdRef.current = viewerId;
  const lastPage = useRef<DeviceMediaPage | null>(null);
  const itemIdsByAsset = useRef(new Map<string, string>());
  const nextCursorRef = useRef<string | null>(null);
  const companions = useRef<DeviceMediaPage['companions']>(undefined);
  const verifier = useRef<ReturnType<typeof createGalleryVerification> | null>(null);
  const sessionRef = useRef<Promise<ReturnType<typeof createGalleryVerification> | void> | null>(null);
  const force = useRef(new Set<string>());
  const [restoring, setRestoring] = useState(new Set<string>());
  const pendingRestores = useRef(new Set<string>());
  const windowRequest = useRef<string[] | undefined>(undefined);
  useEffect(() => {
    force.current.clear();
  }, [serverContextKey]);
  const onVisibleDeviceIds = useCallback((ids: string[]) => {
    setVisibleIds((current) =>
      current.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids
    );
  }, []);

  const loadPage = useCallback(
    async (reset: boolean, updates?: string[], resume?: DeviceMediaPage | null, direct?: string[]) => {
      if (!enabled || capability !== 'available') return;
      if (!reset && !direct) {
        if (loadMoreInFlightRef.current || !nextCursorRef.current) return;
        loadMoreInFlightRef.current = true;
      }
      const operation = reset ? ++operationRef.current : operationRef.current;
      const current = () => operation === operationRef.current && (!direct || direct === windowRequest.current);
      if (reset) {
        setIndexing(false);
        windowRequest.current = undefined;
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
      else if (!direct) setLoadingMore(true);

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
            cursor: reset || direct ? undefined : (nextCursorRef.current ?? undefined),
            cameraRollIds: direct?.filter((id) => !itemIdsByAsset.current.has(id)),
            limit: LIBRARY_PAGE_SIZE,
            companions: companions.current,
            shouldContinue: () => operation === operationRef.current,
            resolveDetails: false,
          }));
        if (!current()) return;
        if (direct && page.permission.accessPrivileges !== companions.current?.access) {
          void loadPage(true);
          return;
        }

        // Keep the chronological boundary and retry the same cursor on refresh.
        if (
          !reset &&
          page.permission.granted &&
          (page.error === 'enumeration-failed' || (!direct && page.nextCursor === nextCursorRef.current))
        ) {
          setPermission(page.permission);
          setInterrupted(true);
          return;
        }

        // Returning from the share sheet refreshes page one. Recheck a deeper
        // photo before replacing the list so the viewer never loses its row.
        let rows = page.items;
        const viewed = reset && viewerIdRef.current && itemsRef.current.find((item) => item.id === viewerIdRef.current);
        if (viewed && page.companions && !rows.some((item) => item.id === viewed.id)) {
          const refreshed = await listDeviceMediaPage({
            scope: 'camera-roll',
            cameraRollIds: [viewed.platformAssetId],
            companions: page.companions,
            resolveDetails: false,
          });
          if (!current()) return;
          if (refreshed.permission.accessPrivileges !== page.permission.accessPrivileges) {
            void loadPage(true);
            return;
          }
          rows = appendDeviceMediaItems(rows, refreshed.items);
        }

        // Retain the head for reconnect and the current neighborhood for
        // reversing. Visiting scattered years must not grow the hydrated list.
        const keep =
          direct && new Set([...direct, ...(lastPage.current?.items.map((item) => item.platformAssetId) ?? [])]);
        const previous = keep ? itemsRef.current.filter((item) => keep.has(item.platformAssetId)) : itemsRef.current;
        const added = reset ? rows : rows.filter((item) => !itemIdsByAsset.current.has(item.platformAssetId));
        const nextItems = reset || !page.permission.granted ? rows : appendDeviceMediaItems(previous, added);
        // Publish phone pixels before any SQLite, file size or PhotoKit detail reads.
        setPermission(page.permission);
        // A foreground refresh must not clamp a deep viewport to page one
        // while the replacement index is pending. Limited grants can change
        // their selected IDs without changing the permission status.
        if (reset && (!page.companions || page.permission.accessPrivileges !== 'all')) setTimeline(undefined);
        if (!direct) {
          setNextCursor(page.nextCursor);
          nextCursorRef.current = page.nextCursor;
          companions.current = page.companions;
        }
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
        if (direct) itemIdsByAsset.current.clear();
        for (const item of direct ? nextItems : added) itemIdsByAsset.current.set(item.platformAssetId, item.id);
        if (direct && page.permission.granted) {
          // A photo can leave Camera Roll between indexing and a direct read.
          // A missing candidate cannot keep a server photo waiting forever.
          const absent = new Set(direct.filter((id) => !itemIdsByAsset.current.has(id)));
          if (absent.size) setTimeline((rows) => rows?.filter((row) => !absent.has(row.assetId)));
        }
        itemsRef.current = nextItems;
        if (!direct) lastPage.current = reset ? page : { ...page, items: nextItems };
        setItems(nextItems);
        if (reset && page.companions) {
          setIndexing(true);
          // Publish the head before indexing years of positions. Cursor paging
          // stays available if the provider cannot supply a complete index.
          void cameraRollTimeline(page.companions)
            .then((rows) => {
              if (current()) setTimeline(rows);
            })
            .catch(() => {
              if (current()) setTimeline(undefined);
            })
            .finally(() => {
              if (current()) setIndexing(false);
            });
        }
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
        if (current()) {
          if (reset) setTimeline(undefined);
          if (!reset) setInterrupted(true);
          console.error('Failed to read device media permissions', error);
          setError('permission');
        }
      } finally {
        if (current() && !direct) {
          loadMoreInFlightRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [accountId, capability, enabled, serverContextKey, serverId, signedIn]
  );

  useEffect(() => {
    if (!enabled || !timeline || !wanted || loading || loadingMore || interrupted) return;
    if (windowRequest.current === wanted) return;
    windowRequest.current = wanted;
    if (wanted.some((id) => !itemIdsByAsset.current.has(id))) void loadPage(false, undefined, undefined, wanted);
  }, [enabled, timeline, wanted, items, loading, loadingMore, interrupted, loadPage]);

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
    setCheckUnavailable(false);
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
                    old.movedTo?.shelfId === next.movedTo?.shelfId &&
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
      .catch(() => {
        if (active()) setCheckUnavailable(true);
        failed();
      });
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
      const requested = [...new Set([...visibleIds, ...(checks ?? [])])].flatMap((id) => byId.get(id) ?? []);
      // Releasing a failed candidate changes demand. Retry it on re-entry
      // or explicit refresh, never in a loop while it stays on screen.
      const retry = new Set(
        requested.filter(({ id }) => force.current.has(id) && !session.has(id)).map(({ id }) => id)
      );
      session.update(requested, retry);
      if (online && signedIn) for (const id of retry) force.current.delete(id);
    });
    return () => {
      live = false;
    };
  }, [canCheck, checks, client, items, online, serverContextKey, signedIn, visibleIds]);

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
    if (interrupted) return loadPage(!!timeline);
    if (!items.length || !permission?.granted) return loadPage(true);
    refreshMembership();
    setError(null);
    const ids = new Set(visibleIds);
    verifier.current?.update(
      items.filter((item) => ids.has(item.id)),
      'refresh'
    );
  }, [interrupted, items, loadPage, permission?.granted, timeline, visibleIds]);
  const loadMore = useCallback(() => loadPage(false), [loadPage]);

  const statuses: Record<string, DeviceMediaStatus> = {};
  const mediaIds: Record<string, string | undefined> = {};
  const moves: DeviceMediaGalleryState['moves'] = {};
  const previous: Record<string, DeviceMediaResolvedStatus | undefined> = {};
  if (badges.target === serverContextKey && permission?.granted) {
    const now = Date.now();
    const canReachTarget = signedIn && online !== false;
    for (const [id, evidence] of Object.entries(badges.entries)) {
      if (evidence.verifiedAt !== undefined && !isRecentVerification(evidence.verifiedAt, now)) {
        statuses[id] = canReachTarget ? 'unchecked' : 'stale';
        continue;
      }
      statuses[id] = !canReachTarget && evidence.verifiedAt !== undefined ? 'stale' : evidence.status;
      if (evidence.mediaId) mediaIds[id] = evidence.mediaId;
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
    indexing: indexing && !timeline,
    checkUnavailable: checkUnavailable || interrupted || error === 'permission',
    timeline: permission?.granted ? timeline : undefined,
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
