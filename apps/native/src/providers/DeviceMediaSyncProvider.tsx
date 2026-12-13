import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DEVICE_MEDIA_CHECK_BATCH_MAX, DEVICE_MEDIA_UPLOAD_CHUNK_MAX } from '@repo/shared/common';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { ClientStatus } from '@/api/_client';
import { CoreApiClient } from '@/api/core.client';
import {
  hashDeviceMediaItem,
  listDeviceMediaAlbums,
  listDeviceMediaPage,
  readDeviceMediaPermission,
  type DeviceMediaItem,
} from '@/lib/device-media-library';
import { buildDeviceMediaUploadRequest, writeDeviceMediaChunk } from '@/lib/device-media-upload';
import { readAppDocumentTextSync, writeAppDocumentText } from '@/lib/document-store';
import { pruneDeviceMediaLedger } from '@/lib/device-media-store';
import { createId } from '@/utils/common';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import {
  cacheVerifiedDeviceMediaItems,
  getDeviceMediaStatusVersion,
  loadDeviceMediaPlacedVersions,
} from '@/utils/device-media-status-cache';
import { storage } from '@/utils/storage';
import {
  accumulateSyncRunSummary,
  advanceSyncDeadline,
  bumpSyncProfileRevision,
  canEnableDeviceMediaSync,
  DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID,
  coalesceSyncRequest,
  createDefaultSyncProfile,
  createEmptySyncRunSummary,
  createSyncMapping,
  getDeviceMediaSyncScopes,
  getNextSyncDeadline,
  parsePersistedSyncProfile,
  serializeSyncProfile,
  type DeviceMediaSyncProfile,
  type DeviceMediaSyncRunStatus,
  type SyncMapping,
  type SyncRunSummary,
} from '@/utils/device-media-sync-state';
import {
  clearDeviceMediaSyncProgressNotification,
  ensureDeviceMediaSyncNotificationPermission,
  updateDeviceMediaSyncProgressNotification,
} from '@/lib/device-media-sync-notifications';
import {
  recordDeviceMediaSyncScope,
  summarizeDeviceMediaSyncBatch,
  verifyDeviceMediaSyncPlacement,
  type DeviceMediaSyncBatchItem,
} from '@/utils/device-media-sync-run';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useServerContext } from '@/providers/ServerProvider';

const PROFILE_FILENAME = 'device-media-sync-profile-v1.json';
const RUNTIME_FILENAME = 'device-media-sync-runtime-v1.json';
const BACKGROUND_TASK = 'spacesilo-device-media-sync';

async function verifySyncAlbumPlacement<T extends DeviceMediaSyncBatchItem & { mediaId?: string }>(
  client: CoreApiClient,
  albumId: string,
  batch: T[],
  alreadyAcknowledged: (item: T) => boolean
) {
  const ids = [
    ...new Set(
      batch.flatMap((item) =>
        item.mediaId && item.placement === 'not-requested' && alreadyAcknowledged(item) ? [item.mediaId] : []
      )
    ),
  ];
  const placed = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += DEVICE_MEDIA_CHECK_BATCH_MAX) {
    const membership = await client.album.syncMembership(albumId, {
      photoIds: ids.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX),
    });
    if (!membership.available) {
      placed.clear();
      break;
    }
    for (const id of membership.photoIds) placed.add(id);
  }
  return batch.map((item) => verifyDeviceMediaSyncPlacement(item, placed, alreadyAcknowledged(item)));
}

const loadBackgroundTask = (): typeof import('expo-background-task') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-background-task') as typeof import('expo-background-task');
};

const loadTaskManager = (): typeof import('expo-task-manager') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-task-manager') as typeof import('expo-task-manager');
};

const loadBattery = (): typeof import('expo-battery') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-battery') as typeof import('expo-battery');
};

const loadNetwork = (): typeof import('expo-network') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-network') as typeof import('expo-network');
};

type DeviceMediaSyncRuntime = {
  status: DeviceMediaSyncRunStatus;
  startedAt: number | null;
  mappingIndex: number;
  batchId: string | null;
  summary: SyncRunSummary;
  error: string | null;
};

type DeviceMediaSyncSettings = Pick<
  DeviceMediaSyncProfile,
  'serverId' | 'accountId' | 'personalGroupId' | 'intervalMinutes' | 'wifiOnly' | 'chargingOnly' | 'collisionPolicy'
>;

type DeviceMediaSyncContextType = {
  profile: DeviceMediaSyncProfile;
  runtime: DeviceMediaSyncRuntime;
  restored: boolean;
  saveSettings: (settings: DeviceMediaSyncSettings) => Promise<boolean>;
  setEnabled: (enabled: boolean) => Promise<void>;
  addMapping: (
    input: Pick<SyncMapping, 'sourceAlbumId' | 'sourceAlbumTitle' | 'targetAlbumId' | 'targetAlbumName'>
  ) => Promise<boolean>;
  removeMapping: (mappingId: string) => Promise<boolean>;
  syncNow: () => Promise<void>;
  cancelRun: () => void;
};

let backgroundRunner: (() => Promise<boolean>) | null = null;

if (Platform.OS !== 'web' && !Platform.isTV) {
  const BackgroundTask = loadBackgroundTask();
  const TaskManager = loadTaskManager();
  TaskManager.defineTask(BACKGROUND_TASK, async () => {
    try {
      return (await (backgroundRunner ? backgroundRunner() : runHeadlessDeviceMediaSync()))
        ? BackgroundTask.BackgroundTaskResult.Success
        : BackgroundTask.BackgroundTaskResult.Failed;
    } catch (error) {
      console.error('Device media background sync failed', error);
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

const emptyRuntime = (status: DeviceMediaSyncRunStatus = 'complete'): DeviceMediaSyncRuntime => ({
  status,
  startedAt: null,
  mappingIndex: 0,
  batchId: null,
  summary: createEmptySyncRunSummary(),
  error: null,
});

const readProfile = () => {
  const raw = readAppDocumentTextSync(PROFILE_FILENAME);
  return (raw && parsePersistedSyncProfile(raw)) || createDefaultSyncProfile();
};

const readRuntime = (): DeviceMediaSyncRuntime => {
  const raw = readAppDocumentTextSync(RUNTIME_FILENAME);
  if (!raw) return emptyRuntime();
  try {
    const value = JSON.parse(raw) as Partial<DeviceMediaSyncRuntime>;
    if (!value || typeof value.status !== 'string') return emptyRuntime();
    return {
      ...emptyRuntime(),
      ...value,
      status: value.status === 'running' || value.status === 'waiting' ? 'interrupted' : value.status,
      summary: value.summary ?? createEmptySyncRunSummary(),
    };
  } catch (error) {
    console.error('Failed to restore device media sync runtime', error);
    return emptyRuntime();
  }
};

const writeStore = <T,>(filename: string, value: T, serialize: (value: T) => string = JSON.stringify) =>
  writeAppDocumentText(filename, serialize(value));

const markMappingAttention = (
  profile: DeviceMediaSyncProfile,
  mappingId: string,
  error: string
): DeviceMediaSyncProfile => ({
  ...profile,
  mappings: profile.mappings.map((candidate) =>
    candidate.id === mappingId ? { ...candidate, status: 'attention', lastError: error } : candidate
  ),
});

const collectSyncScopeItems = async (
  sourceAlbumId: string | undefined,
  shouldContinue: () => boolean
): Promise<{ items: DeviceMediaItem[]; completeScope: boolean; aborted: boolean }> => {
  const scanStartedAt = Date.now();
  const items: DeviceMediaItem[] = [];
  let completeScope = true;
  let cursor: string | undefined;
  do {
    if (!shouldContinue()) return { items, completeScope: false, aborted: true };
    const page = await listDeviceMediaPage({ albumId: sourceAlbumId, cursor, limit: 100 });
    if (page.error) {
      completeScope = false;
      break;
    }
    if (
      !page.permission.granted ||
      page.permission.accessPrivileges === 'limited' ||
      (page.hasMore && !page.nextCursor)
    ) {
      completeScope = false;
    }
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  if (!shouldContinue()) return { items, completeScope: false, aborted: true };
  if (!sourceAlbumId && completeScope) {
    const permission = await readDeviceMediaPermission();
    completeScope = permission.granted && permission.accessPrivileges !== 'limited';
    if (!shouldContinue()) return { items, completeScope: false, aborted: true };
    if (completeScope) {
      const ids = new Set(
        items.flatMap((item) => [item.platformAssetId, ...item.components.map((c) => c.platformAssetId)])
      );
      await pruneDeviceMediaLedger([...ids], scanStartedAt);
    }
  }
  return { items, completeScope, aborted: false };
};

const watchConstraint = (
  subscribe: (update: (allowed: boolean) => void) => { remove(): void },
  read: () => Promise<boolean>
) => {
  let checked: { at: number; allowed: boolean } | undefined;
  let pending: Promise<boolean> | undefined;
  const subscription = subscribe((allowed) => {
    checked = { at: Date.now(), allowed };
  });
  return {
    check() {
      if (checked && Date.now() - checked.at < 30_000) return Promise.resolve(checked.allowed);
      const before = checked;
      return (pending ??= read()
        .catch((error) => {
          console.warn('Failed to check device media sync constraint', error);
          return false;
        })
        .then((allowed) => {
          if (checked === before) checked = { at: Date.now(), allowed };
          return checked?.allowed ?? allowed;
        })
        .finally(() => {
          pending = undefined;
        }));
    },
    remove: () => subscription.remove(),
  };
};

const watchWifi = () => {
  const network = loadNetwork();
  const onWifi = (state: Awaited<ReturnType<typeof network.getNetworkStateAsync>>) =>
    state.isConnected === true && state.type === network.NetworkStateType.WIFI;
  return watchConstraint(
    (update) => network.addNetworkStateListener((state) => update(onWifi(state))),
    async () => onWifi(await network.getNetworkStateAsync())
  );
};

const watchCharging = () => {
  const battery = loadBattery();
  const charging = (state: Awaited<ReturnType<typeof battery.getBatteryStateAsync>>) =>
    state === battery.BatteryState.CHARGING || state === battery.BatteryState.FULL;
  return watchConstraint(
    (update) => battery.addBatteryStateListener(({ batteryState }) => update(charging(batteryState))),
    async () => charging(await battery.getBatteryStateAsync())
  );
};

const createSyncConstraintMonitor = () => {
  let wifi: ReturnType<typeof watchWifi> | undefined;
  let charging: ReturnType<typeof watchCharging> | undefined;
  return {
    async allowed(profile: DeviceMediaSyncProfile) {
      if (Platform.OS === 'web' || Platform.isTV) return false;
      const [wifiAllowed, chargingAllowed] = await Promise.all([
        profile.wifiOnly ? (wifi ??= watchWifi()).check() : true,
        profile.chargingOnly ? (charging ??= watchCharging()).check() : true,
      ]);
      return wifiAllowed && chargingAllowed;
    },
    reset() {
      wifi?.remove();
      charging?.remove();
      wifi = charging = undefined;
    },
  };
};

const persistHeadlessState = (profile: DeviceMediaSyncProfile, runtime: DeviceMediaSyncRuntime) => {
  return writeStore(PROFILE_FILENAME, profile, serializeSyncProfile) && writeStore(RUNTIME_FILENAME, runtime);
};

async function runHeadlessDeviceMediaSync(): Promise<boolean> {
  const constraints = createSyncConstraintMonitor();
  try {
    return await syncHeadless(constraints);
  } finally {
    constraints.reset();
  }
}

async function syncHeadless(constraints: ReturnType<typeof createSyncConstraintMonitor>): Promise<boolean> {
  let profile = readProfile();
  let runtime = readRuntime();
  const now = Date.now();
  const due =
    profile.enabled &&
    (profile.activeRunId !== null ||
      profile.pendingRequested ||
      (profile.nextRunAt !== null && profile.nextRunAt <= now));
  if (!profile.enabled || !due) return true;
  if (!(await constraints.allowed(profile))) {
    runtime = { ...runtime, status: 'waiting', error: null };
    await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
    return persistHeadlessState(profile, runtime);
  }

  const storedServers = await storage.get('servers');
  let connection: { id: string; baseUrl: string } | null = null;
  try {
    const connections: unknown = storedServers ? JSON.parse(storedServers) : [];
    if (Array.isArray(connections)) {
      const candidate = connections.find(
        (value): value is { id: string; baseUrl: string } =>
          typeof value === 'object' &&
          value !== null &&
          'id' in value &&
          value.id === profile.serverId &&
          'baseUrl' in value &&
          typeof value.baseUrl === 'string'
      );
      connection = candidate ?? null;
    }
  } catch (error) {
    console.error('Failed to read the device sync server connection', error);
  }
  if (!connection) {
    runtime = { ...runtime, status: 'waiting', error: 'errors.deviceMediaSyncTargetUnavailable' };
    await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
    return persistHeadlessState(profile, runtime);
  }

  const connectionId = connection.id;
  const refreshKey = `spacesilo-server-${connectionId}-refresh-token`;
  const client = new CoreApiClient({
    baseUrl: connection.baseUrl,
    loadRefreshToken: async () => (await storage.get(refreshKey)) ?? undefined,
    saveRefreshToken: async (token) => {
      if (token) await storage.set(refreshKey, token);
      else await storage.delete(refreshKey);
    },
    getRefreshLockKey: () => connectionId,
  });
  const personalGroupId = profile.personalGroupId;
  if (!(await client.reconnect()) || client.account?.id !== profile.accountId || !personalGroupId) {
    runtime = { ...runtime, status: 'waiting', error: 'errors.deviceMediaSyncTargetUnavailable' };
    await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
    return persistHeadlessState(profile, runtime);
  }

  const resumed = Boolean(profile.activeRunId);
  const runId = profile.activeRunId ?? createId();
  const advanced =
    !resumed && profile.nextRunAt && profile.nextRunAt <= now
      ? advanceSyncDeadline(profile.nextRunAt, now, profile.intervalMinutes)
      : null;
  profile = {
    ...profile,
    activeRunId: runId,
    lastRunAt: now,
    pendingRequested: false,
    nextRunAt: advanced?.nextRunAt ?? profile.nextRunAt ?? getNextSyncDeadline(now, profile.intervalMinutes),
  };
  runtime = resumed ? { ...runtime, status: 'running', error: null } : { ...emptyRuntime('running'), startedAt: now };
  if (!persistHeadlessState(profile, runtime)) return false;

  const installationId = await getDeviceMediaInstallationId();
  let summary = runtime.summary;
  const sourceAlbums = profile.mappings.length ? await listDeviceMediaAlbums() : null;
  const scopes = getDeviceMediaSyncScopes(profile.mappings);

  for (let index = runtime.mappingIndex; index < scopes.length; index += 1) {
    const scope = scopes[index];
    const mapping = scope.mapping;
    const latestScopeProfile = readProfile();
    if (
      !latestScopeProfile.enabled ||
      latestScopeProfile.activeRunId !== runId ||
      latestScopeProfile.revision !== profile.revision
    ) {
      await clearDeviceMediaSyncProgressNotification();
      return true;
    }
    if (mapping && !latestScopeProfile.mappings.some((candidate) => candidate.id === mapping.id)) {
      runtime = { ...runtime, mappingIndex: index + 1 };
      if (!persistHeadlessState(profile, runtime)) return false;
      continue;
    }
    runtime = { ...runtime, status: 'running', mappingIndex: index, batchId: null, error: null };
    if (!persistHeadlessState(profile, runtime)) return false;
    await updateDeviceMediaSyncProgressNotification({
      phase: 'scanning',
      scopeCurrent: index + 1,
      scopeTotal: scopes.length,
    });

    if (!profile.enabled) {
      await clearDeviceMediaSyncProgressNotification();
      return true;
    }
    const hasSource = mapping && sourceAlbums?.albums.some((album) => album.id === mapping.sourceAlbumId);
    if (
      mapping &&
      (!hasSource || !(await client.album.syncMembership(mapping.targetAlbumId, { photoIds: [] })).available)
    ) {
      const error = !hasSource
        ? 'errors.deviceMediaSyncSourceUnavailable'
        : 'errors.deviceMediaSyncTargetAlbumUnavailable';
      profile = markMappingAttention(profile, mapping.id, error);
      summary = { ...summary, failed: summary.failed + 1, attention: summary.attention + 1 };
      runtime = { ...runtime, mappingIndex: index + 1, summary, error };
      if (!persistHeadlessState(profile, runtime)) return false;
      continue;
    }

    const { items, completeScope, aborted } = await collectSyncScopeItems(mapping?.sourceAlbumId, () => {
      const latest = readProfile();
      return latest.enabled && latest.activeRunId === runId && latest.revision === profile.revision;
    });
    if (aborted) {
      await clearDeviceMediaSyncProgressNotification();
      return true;
    }

    const placedVersions = mapping
      ? await loadDeviceMediaPlacedVersions(profile.serverId, profile.accountId, mapping.id, items)
      : null;
    const batch: Array<
      DeviceMediaSyncBatchItem & {
        acknowledgedPlacement?: boolean;
        verifiedItem?: DeviceMediaItem;
        mediaId?: string;
        receiptId?: string;
      }
    > = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex];
      const latest = readProfile();
      if (!latest.enabled || latest.activeRunId !== runId || latest.revision !== profile.revision) {
        await clearDeviceMediaSyncProgressNotification();
        return true;
      }
      if (!(await constraints.allowed(profile))) {
        runtime = { ...runtime, status: 'waiting', error: null };
        await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
        persistHeadlessState(profile, runtime);
        return true;
      }
      await updateDeviceMediaSyncProgressNotification({
        phase: 'uploading',
        current: itemIndex,
        total: items.length,
        scopeCurrent: index + 1,
        scopeTotal: scopes.length,
      });
      const identity = bytesToHex(
        sha256(
          new TextEncoder().encode(
            JSON.stringify([
              runId,
              profile.revision,
              scope.id,
              item.id,
              item.components.map((component) => component.modificationTime ?? null),
            ])
          )
        )
      );
      const clientUploadId = `sync-${identity.slice(0, 64)}`;
      const hashed = await hashDeviceMediaItem(item);
      const acknowledgedPlacement = placedVersions?.get(item.id) === getDeviceMediaStatusVersion(hashed.item);
      const request = buildDeviceMediaUploadRequest(hashed.item, hashed, {
        clientUploadId,
        installationId,
        albumId: mapping && !acknowledgedPlacement ? mapping.targetAlbumId : undefined,
      });
      if (!request) {
        batch.push({
          status: 'failed',
          error: 'errors.deviceMediaSyncFailed',
        });
        continue;
      }

      try {
        const started = await client.gallery.startDeviceMediaUpload(request);
        if (started.outcome === 'blocked') {
          batch.push({ status: 'skipped', result: 'excluded' as const });
          continue;
        }
        if (started.outcome === 'committed') {
          batch.push({
            status: 'uploaded',
            result: 'deduplicated' as const,
            placement: started.placement,
            acknowledgedPlacement,
            verifiedItem: hashed.item,
            mediaId: started.mediaId,
            receiptId: started.receiptId,
          });
          continue;
        }
        if (started.outcome === 'skipped') {
          batch.push({
            status: 'skipped',
            result: 'excluded' as const,
            collisionAction: profile.collisionPolicy === 'skip' ? ('skip' as const) : undefined,
          });
          continue;
        }
        if (!started.session) throw new Error('errors.deviceMediaSyncFailed');

        for (const serverComponent of started.session.components) {
          const localComponent = hashed.item.components[serverComponent.position];
          const expected = request.components[serverComponent.position];
          if (!localComponent || !expected) throw new Error('errors.deviceMediaSyncFailed');
          let offset = serverComponent.bytesReceived;
          while (offset < expected.size) {
            if (!(await constraints.allowed(profile))) {
              runtime = { ...runtime, status: 'waiting', error: null };
              await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
              persistHeadlessState(profile, runtime);
              return true;
            }
            const latest = readProfile();
            if (!latest.enabled || latest.activeRunId !== runId || latest.revision !== profile.revision) {
              await client.gallery.cancelDeviceMediaUpload(started.session.id);
              await clearDeviceMediaSyncProgressNotification();
              return true;
            }
            const length = Math.min(DEVICE_MEDIA_UPLOAD_CHUNK_MAX, expected.size - offset);
            const chunk = writeDeviceMediaChunk(
              localComponent,
              offset,
              length,
              'device-sync-chunks',
              clientUploadId,
              'errors.deviceMediaSyncFailed'
            );
            try {
              const uploaded = await client.gallery.uploadDeviceMediaChunk(
                started.session.id,
                serverComponent.id,
                offset,
                chunk
              );
              offset = uploaded.bytesReceived;
            } finally {
              if (chunk.exists) chunk.delete();
            }
          }
        }

        let finalized = await client.gallery.finalizeDeviceMediaUpload(started.session.id, {});
        let collisionAction: 'rename' | 'skip' | undefined;
        while (finalized.outcome === 'collision' && finalized.collision) {
          collisionAction = profile.collisionPolicy;
          finalized = await client.gallery.finalizeDeviceMediaUpload(started.session.id, {
            conflict: collisionAction,
            collisionVersion: finalized.collision.version,
          });
        }
        batch.push({
          status: finalized.outcome === 'committed' ? 'uploaded' : 'skipped',
          result: finalized.outcome === 'committed' ? ('uploaded' as const) : ('excluded' as const),
          placement: finalized.placement,
          collisionAction,
          acknowledgedPlacement,
          verifiedItem: hashed.item,
          mediaId: finalized.mediaId,
          receiptId: finalized.receiptId,
        });
      } catch (error) {
        console.error('Headless device media upload failed', error);
        batch.push({
          status: 'failed',
          error: 'errors.deviceMediaSyncFailed',
        });
      }
    }
    if (items.length > 0) {
      await updateDeviceMediaSyncProgressNotification({
        phase: 'uploading',
        current: items.length,
        total: items.length,
        scopeCurrent: index + 1,
        scopeTotal: scopes.length,
      });
    }

    await cacheVerifiedDeviceMediaItems(
      batch.flatMap((item) =>
        item.status === 'uploaded' && item.mediaId && item.verifiedItem
          ? [
              {
                accountId: profile.accountId,
                item: item.verifiedItem,
                mediaId: item.mediaId,
                receiptId: item.receiptId,
                placedAlbumIds: mapping && item.placement === 'placed' ? [mapping.targetAlbumId] : [],
                placementMappingIds: mapping && item.placement === 'placed' ? [mapping.id] : [],
                serverId: profile.serverId,
              },
            ]
          : []
      )
    );
    const verifiedBatch = mapping
      ? await verifySyncAlbumPlacement(client, mapping.targetAlbumId, batch, (item) =>
          Boolean(item.acknowledgedPlacement)
        )
      : batch;
    const result = summarizeDeviceMediaSyncBatch(verifiedBatch, completeScope);
    summary = accumulateSyncRunSummary(summary, result.summary);
    if (mapping) {
      profile = recordDeviceMediaSyncScope(profile, mapping.id, result);
    }
    runtime = {
      ...runtime,
      mappingIndex: index + 1,
      summary,
      error: result.error,
    };
    if (!persistHeadlessState(profile, runtime)) return false;
  }

  const failed = summary.failed > 0 || summary.attention > 0;
  profile = {
    ...profile,
    activeRunId: null,
    pendingRequested: readProfile().pendingRequested,
    lastResult: summary,
  };
  runtime = { ...runtime, status: failed ? 'failed' : 'complete', mappingIndex: 0 };
  await clearDeviceMediaSyncProgressNotification();
  return persistHeadlessState(profile, runtime);
}

const DeviceMediaSyncContext = createContext<DeviceMediaSyncContextType | undefined>(undefined);

export const DeviceMediaSyncProvider = ({ children }: { children: ReactNode }) => {
  const { servers } = useServerContext();
  const uploads = useDeviceMediaUpload();
  const [constraints] = useState(createSyncConstraintMonitor);
  const [profile, setProfileState] = useState<DeviceMediaSyncProfile>(() => readProfile());
  const [runtime, setRuntimeState] = useState<DeviceMediaSyncRuntime>(() => readRuntime());
  const [restored, setRestored] = useState(false);
  const profileRef = useRef(profile);
  const runtimeRef = useRef(runtime);
  const running = useRef<Promise<boolean> | null>(null);
  const stopGeneration = useRef(0);
  const notificationProgressKey = useRef('');

  const setProfile = useCallback((next: DeviceMediaSyncProfile) => {
    profileRef.current = next;
    setProfileState(next);
  }, []);

  const setRuntime = useCallback((next: DeviceMediaSyncRuntime) => {
    runtimeRef.current = next;
    setRuntimeState(next);
  }, []);

  const syncProfile = useCallback(
    (update: (current: DeviceMediaSyncProfile) => DeviceMediaSyncProfile) => {
      const next = update(profileRef.current);
      setProfile(next);
      return next;
    },
    [setProfile]
  );

  const syncRuntime = useCallback(
    (update: (current: DeviceMediaSyncRuntime) => DeviceMediaSyncRuntime) => {
      const next = update(runtimeRef.current);
      setRuntime(next);
      return next;
    },
    [setRuntime]
  );

  const boundServer = useCallback(() => {
    const current = profileRef.current;
    return servers.find(
      (server) =>
        server.id === current.serverId &&
        server.client.status === ClientStatus.LOGGED_IN &&
        server.client.account?.id === current.accountId
    );
  }, [servers]);

  const constraintsAllowed = useCallback(() => constraints.allowed(profileRef.current), [constraints]);

  const runRef = useRef<() => Promise<boolean>>(async () => false);

  const run = () => {
    if (running.current) return running.current;
    let started = false;
    const operation = (async () => {
      const current = profileRef.current;
      if (!current.enabled || !uploads.restored) return false;
      if (!boundServer()) {
        setRuntime({
          ...runtimeRef.current,
          status: 'waiting',
          error: 'errors.deviceMediaSyncTargetUnavailable',
        });
        await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
        return false;
      }
      if (!(await constraintsAllowed())) {
        setRuntime({ ...runtimeRef.current, status: 'waiting' });
        await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
        return false;
      }

      const resumed = Boolean(current.activeRunId);
      const runId = current.activeRunId ?? createId();
      const now = Date.now();
      const advanced =
        !resumed && current.nextRunAt && current.nextRunAt <= now
          ? advanceSyncDeadline(current.nextRunAt, now, current.intervalMinutes)
          : null;
      const generation = ++stopGeneration.current;
      const nextProfile: DeviceMediaSyncProfile = {
        ...current,
        activeRunId: runId,
        lastRunAt: now,
        pendingRequested: false,
        nextRunAt: advanced?.nextRunAt ?? current.nextRunAt ?? getNextSyncDeadline(now, current.intervalMinutes),
      };
      started = true;
      setProfile(nextProfile);
      uploads.resumeRun(runId);
      setRuntime(
        resumed
          ? { ...runtimeRef.current, status: 'running', error: null }
          : { ...emptyRuntime('running'), startedAt: now }
      );

      let summary = runtimeRef.current.summary;
      const scopes = getDeviceMediaSyncScopes(current.mappings);
      for (let index = runtimeRef.current.mappingIndex; index < scopes.length; index += 1) {
        if (generation !== stopGeneration.current || !profileRef.current.enabled) break;
        if (!(await constraintsAllowed())) {
          setRuntime({ ...runtimeRef.current, status: 'waiting' });
          await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
          return false;
        }

        const scope = scopes[index];
        const mapping = scope.mapping;
        syncRuntime((value) => ({ ...value, mappingIndex: index, status: 'running', error: null }));
        await updateDeviceMediaSyncProgressNotification({
          phase: 'scanning',
          scopeCurrent: index + 1,
          scopeTotal: scopes.length,
        });
        const server = boundServer();
        if (!server || !current.personalGroupId) {
          syncRuntime((value) => ({
            ...value,
            status: 'interrupted',
            error: 'errors.deviceMediaSyncTargetUnavailable',
          }));
          return false;
        }

        try {
          if (mapping && !profileRef.current.mappings.some((candidate) => candidate.id === mapping.id)) {
            syncRuntime((value) => ({ ...value, mappingIndex: index + 1 }));
            continue;
          }
          const sourceLibrary = mapping ? await listDeviceMediaAlbums() : null;
          const hasSource = mapping && sourceLibrary?.albums.some((album) => album.id === mapping.sourceAlbumId);
          if (
            mapping &&
            (!hasSource ||
              !(await server.client.album.syncMembership(mapping.targetAlbumId, { photoIds: [] })).available)
          ) {
            const error = !hasSource
              ? 'errors.deviceMediaSyncSourceUnavailable'
              : 'errors.deviceMediaSyncTargetAlbumUnavailable';
            syncProfile((value) => markMappingAttention(value, mapping.id, error));
            summary.failed += 1;
            summary.attention += 1;
            syncRuntime((value) => ({ ...value, summary, mappingIndex: index + 1 }));
            continue;
          }

          const { items, completeScope, aborted } = await collectSyncScopeItems(
            mapping?.sourceAlbumId,
            () => generation === stopGeneration.current && profileRef.current.enabled
          );

          if (aborted || generation !== stopGeneration.current || !profileRef.current.enabled) break;
          let batchId = runtimeRef.current.batchId;
          if (!resumed || (batchId && !uploads.hasBatch(batchId))) batchId = null;
          if (items.length > 0 && !batchId) {
            const placedVersions = mapping
              ? await loadDeviceMediaPlacedVersions(current.serverId, current.accountId, mapping.id, items)
              : undefined;
            if (generation !== stopGeneration.current || !profileRef.current.enabled) break;
            batchId = uploads.startUploads(
              items,
              { serverId: current.serverId, albumId: mapping?.targetAlbumId },
              {
                runId,
                mappingId: scope.id,
                profileRevision: current.revision,
                collisionPolicy: current.collisionPolicy,
                placedVersions,
              }
            );
          }

          syncRuntime((value) => ({ ...value, batchId }));
          const batch = batchId ? await uploads.waitForBatch(batchId) : [];
          if (batch.some((item) => item.status === 'suspended')) {
            syncRuntime((value) => ({
              ...value,
              status: 'waiting',
              error: 'errors.deviceMediaSyncTargetUnavailable',
            }));
            return false;
          }
          const verifiedBatch = mapping
            ? await verifySyncAlbumPlacement(
                server.client,
                mapping.targetAlbumId,
                batch,
                (item) => item.automatic?.requestPlacement === false
              )
            : batch;
          const result = summarizeDeviceMediaSyncBatch(verifiedBatch, completeScope);
          summary = accumulateSyncRunSummary(summary, result.summary);
          if (mapping) {
            syncProfile((value) => recordDeviceMediaSyncScope(value, mapping.id, result));
          }
          syncRuntime((value) => ({
            ...value,
            summary,
            mappingIndex: index + 1,
            batchId: null,
            error: result.error,
          }));
        } catch (error) {
          const message = error instanceof Error ? error.message : 'errors.deviceMediaSyncFailed';
          if (mapping) {
            syncProfile((value) => markMappingAttention(value, mapping.id, message));
          }
          summary.failed += 1;
          summary.attention += 1;
          syncRuntime((value) => ({
            ...value,
            summary,
            mappingIndex: index + 1,
            batchId: null,
            error: message,
          }));
        }
      }

      if (generation !== stopGeneration.current || !profileRef.current.enabled) return false;
      const failed = summary.failed > 0 || summary.attention > 0;
      syncProfile((value) => ({
        ...value,
        activeRunId: null,
        pendingRequested: value.pendingRequested,
        lastResult: summary,
      }));
      syncRuntime((value) => ({ ...value, status: failed ? 'failed' : 'complete', mappingIndex: 0 }));
      await clearDeviceMediaSyncProgressNotification();
      return true;
    })();
    running.current = operation.finally(() => {
      running.current = null;
      if (started && profileRef.current.pendingRequested) {
        void runRef.current();
      }
    });
    return running.current;
  };
  runRef.current = run;

  const saveSettings = async (settings: DeviceMediaSyncSettings) => {
    if (profileRef.current.enabled) return false;
    uploads.cancelAutomatic();
    const current = profileRef.current;
    const targetChanged =
      settings.serverId !== current.serverId ||
      settings.accountId !== current.accountId ||
      settings.personalGroupId !== current.personalGroupId;
    const changed = bumpSyncProfileRevision({
      ...current,
      ...settings,
      intervalMinutes: Math.max(1, Math.round(settings.intervalMinutes)),
      nextRunAt: null,
      pendingRequested: false,
      mappings: targetChanged
        ? []
        : current.mappings.map((mapping) => ({
            ...mapping,
            status: 'disabled',
            lastError: null,
          })),
    });
    setProfile(changed);
    return true;
  };

  const setEnabled = async (enabled: boolean) => {
    const current = profileRef.current;
    if (enabled) {
      if (!canEnableDeviceMediaSync(current) || !boundServer()) {
        return;
      }
      await ensureDeviceMediaSyncNotificationPermission();
      const now = Date.now();
      setProfile({
        ...current,
        enabled: true,
        nextRunAt: getNextSyncDeadline(now, current.intervalMinutes),
        pendingRequested: true,
        mappings: current.mappings.map((mapping) => ({ ...mapping, status: 'pending' })),
      });
      setRuntime(emptyRuntime('running'));
      void runRef.current();
      return;
    }
    if (current.activeRunId) uploads.cancelRun(current.activeRunId);
    uploads.cancelAutomatic();
    stopGeneration.current += 1;
    setProfile({
      ...current,
      enabled: false,
      pendingRequested: false,
      activeRunId: null,
      nextRunAt: null,
      mappings: current.mappings.map((mapping) => ({ ...mapping, status: 'disabled' })),
    });
    setRuntime(emptyRuntime('complete'));
    void clearDeviceMediaSyncProgressNotification();
  };

  const addMapping = async (
    input: Pick<SyncMapping, 'sourceAlbumId' | 'sourceAlbumTitle' | 'targetAlbumId' | 'targetAlbumName'>
  ) => {
    if (profileRef.current.enabled) return false;
    const mapping = createSyncMapping({ ...input, status: 'disabled' }, profileRef.current.revision + 1);
    setProfile(
      bumpSyncProfileRevision({
        ...profileRef.current,
        mappings: [...profileRef.current.mappings, mapping],
      })
    );
    return true;
  };

  const removeMapping = async (mappingId: string) => {
    const mapping = profileRef.current.mappings.find((candidate) => candidate.id === mappingId);
    if (!mapping || (profileRef.current.enabled && mapping.status !== 'attention')) return false;
    if (profileRef.current.enabled) {
      uploads.cancelMapping(mappingId);
      setProfile({
        ...profileRef.current,
        mappings: profileRef.current.mappings.filter((candidate) => candidate.id !== mappingId),
      });
      return true;
    }
    setProfile(
      bumpSyncProfileRevision({
        ...profileRef.current,
        mappings: profileRef.current.mappings.filter((mapping) => mapping.id !== mappingId),
      })
    );
    return true;
  };

  const syncNow = async () => {
    if (!profileRef.current.enabled || running.current) {
      if (profileRef.current.enabled) syncProfile(coalesceSyncRequest);
      return;
    }
    syncProfile(coalesceSyncRequest);
    await runRef.current();
  };

  const cancelRun = () => {
    const runId = profileRef.current.activeRunId;
    if (runId) uploads.cancelRun(runId);
    stopGeneration.current += 1;
    syncProfile((value) => ({ ...value, activeRunId: null, pendingRequested: false }));
    setRuntime({ ...runtimeRef.current, status: 'canceled' });
    void clearDeviceMediaSyncProgressNotification();
  };

  useEffect(() => {
    setRestored(true);
    if (!uploads.restored) return;
    const timer = setTimeout(() => {
      const current = profileRef.current;
      if (
        current.enabled &&
        ((current.nextRunAt !== null && current.nextRunAt <= Date.now()) ||
          current.pendingRequested ||
          current.activeRunId)
      ) {
        void runRef.current();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [uploads.restored]);

  useEffect(() => () => constraints.reset(), [constraints]);

  useEffect(() => {
    if (!restored || Platform.OS === 'web' || Platform.isTV) return;
    const BackgroundTask = loadBackgroundTask();
    const register = async () => {
      if (!profile.enabled) {
        await BackgroundTask.unregisterTaskAsync(BACKGROUND_TASK).catch(() => undefined);
        return;
      }
      const status = await BackgroundTask.getStatusAsync();
      if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
      await BackgroundTask.registerTaskAsync(BACKGROUND_TASK, {
        minimumInterval: Math.max(15, profile.intervalMinutes),
      });
    };
    void register().catch((error) => console.error('Failed to update device media background task', error));
  }, [profile.enabled, profile.intervalMinutes, restored]);

  useEffect(() => {
    backgroundRunner = async () => {
      syncProfile(coalesceSyncRequest);
      return runRef.current();
    };
    return () => {
      backgroundRunner = null;
    };
  }, [syncProfile]);

  useEffect(() => {
    uploads.setAutomaticEligibility(async (item) => {
      const current = profileRef.current;
      const automatic = item.automatic;
      return Boolean(
        automatic &&
        current.enabled &&
        current.activeRunId === automatic.runId &&
        current.revision === automatic.profileRevision &&
        (automatic.mappingId === DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID ||
          current.mappings.some((mapping) => mapping.id === automatic.mappingId)) &&
        boundServer() &&
        (await constraintsAllowed())
      );
    });
    return () => uploads.setAutomaticEligibility(null);
  }, [boundServer, constraintsAllowed, uploads]);

  useEffect(() => {
    if (runtime.status !== 'running' || !profile.activeRunId || !runtime.batchId) {
      return;
    }
    const batch = uploads.items.filter((item) => item.batchId === runtime.batchId);
    if (!batch.length) return;
    const completed = batch.filter(
      (item) =>
        item.status === 'uploaded' ||
        item.status === 'skipped' ||
        item.status === 'canceled' ||
        item.status === 'failed'
    ).length;
    const key = `${runtime.batchId}:${completed}:${batch.length}`;
    if (notificationProgressKey.current === key) return;
    notificationProgressKey.current = key;
    void updateDeviceMediaSyncProgressNotification({
      phase: 'uploading',
      current: completed,
      total: batch.length,
      scopeCurrent: runtime.mappingIndex + 1,
      scopeTotal: getDeviceMediaSyncScopes(profile.mappings).length,
    });
  }, [profile.activeRunId, profile.mappings, runtime.batchId, runtime.mappingIndex, runtime.status, uploads.items]);

  useEffect(() => {
    if (!restored) return;
    if (!writeStore(PROFILE_FILENAME, profile, serializeSyncProfile)) {
      syncRuntime((value) => ({ ...value, error: 'errors.deviceMediaSyncPersist' }));
    }
  }, [profile, restored, syncRuntime]);

  useEffect(() => {
    if (!restored) return;
    if (!writeStore(RUNTIME_FILENAME, runtime)) {
      console.error('Could not save device media sync runtime');
    }
  }, [restored, runtime]);

  useEffect(() => {
    if (!restored || !profile.enabled) return;
    const timer = setInterval(() => {
      if (
        !profileRef.current.activeRunId &&
        profileRef.current.nextRunAt &&
        profileRef.current.nextRunAt <= Date.now()
      ) {
        syncProfile(coalesceSyncRequest);
      }
      if (
        !running.current &&
        (profileRef.current.pendingRequested ||
          (profileRef.current.activeRunId && ['waiting', 'interrupted'].includes(runtimeRef.current.status)))
      ) {
        void runRef.current();
      }
    }, 30_000);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') constraints.reset();
      if (state === 'active' && (profileRef.current.pendingRequested || Boolean(profileRef.current.activeRunId))) {
        void runRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [constraints, profile.enabled, restored, syncProfile]);

  return (
    <DeviceMediaSyncContext.Provider
      value={{
        profile,
        runtime,
        restored,
        saveSettings,
        setEnabled,
        addMapping,
        removeMapping,
        syncNow,
        cancelRun,
      }}
    >
      {children}
    </DeviceMediaSyncContext.Provider>
  );
};

export const useDeviceMediaSync = () => {
  const context = useContext(DeviceMediaSyncContext);
  if (!context) throw new Error('useDeviceMediaSync must be used within DeviceMediaSyncProvider');
  return context;
};
