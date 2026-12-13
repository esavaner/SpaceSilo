import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { ClientStatus } from '@/api/_client';
import { CoreApiClient } from '@/api/core.client';
import { startDeviceMediaBaseline, type DeviceMediaBaseline } from '@/lib/device-media-baseline';
import { readAppDocumentTextSync, writeAppDocumentText } from '@/lib/document-store';
import { createId } from '@/utils/common';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { cacheVerifiedDeviceMediaItems, reconcileUnconfirmedUploads } from '@/utils/device-media-status-cache';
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
import { recordDeviceMediaSyncScope } from '@/utils/device-media-sync-run';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useServerContext } from '@/providers/ServerProvider';
import {
  runDeviceMediaSync,
  runDeviceMediaUploadBatch,
  transferDeviceMediaItem,
  type DeviceMediaSyncUploadResult,
} from '@/lib/device-media-sync-runner';

const PROFILE_FILENAME = 'device-media-sync-profile-v1.json';
const RUNTIME_FILENAME = 'device-media-sync-runtime-v1.json';
const BACKGROUND_TASK = 'spacesilo-device-media-sync';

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
  baseline?: ReturnType<DeviceMediaBaseline['finish']>;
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
  const scopes = getDeviceMediaSyncScopes(profile.mappings);
  const shouldContinue = () => {
    const latest = readProfile();
    return latest.enabled && latest.activeRunId === runId && latest.revision === profile.revision;
  };
  // The headless runtime reads the profile from disk. Sample it during hashing and
  // always recheck at the runner's normal stage boundaries.
  let nextProfileCheck = 0;
  const shouldContinueHash = () => {
    const now = performance.now();
    if (now < nextProfileCheck) return true;
    if (!shouldContinue()) return false;
    nextProfileCheck = now + 100;
    return true;
  };
  let runnerResult;
  try {
    runnerResult = await runDeviceMediaSync({
      client,
      installationId,
      profile,
      runId,
      startScopeIndex: runtime.mappingIndex,
      initialSummary: runtime.summary,
      shouldContinue,
      shouldContinueHash,
      canContinue: () => constraints.allowed(profile),
      onScopeStart: async (_scope, index, total) => {
        runtime = { ...runtime, status: 'running', mappingIndex: index, batchId: null, error: null };
        if (!persistHeadlessState(profile, runtime)) throw new Error('errors.deviceMediaSyncPersist');
        await updateDeviceMediaSyncProgressNotification({
          phase: 'scanning',
          scopeCurrent: index + 1,
          scopeTotal: total,
        });
      },
      uploadBatch: async (items, scope, prepared) => {
        let completed = 0;
        await updateDeviceMediaSyncProgressNotification({
          phase: 'uploading',
          current: 0,
          total: items.length,
          scopeCurrent: scopes.findIndex((candidate) => candidate.id === scope.id) + 1,
          scopeTotal: scopes.length,
        });
        const batch = await runDeviceMediaUploadBatch(items, async (item): Promise<DeviceMediaSyncUploadResult> => {
          const identity = bytesToHex(
            sha256(
              new TextEncoder().encode(
                JSON.stringify([
                  runId,
                  profile.revision,
                  scope.id,
                  item.id,
                  item.components.map((component) => [component.modificationTime ?? null, component.size ?? null]),
                ])
              )
            )
          );
          try {
            const transfer = await transferDeviceMediaItem({
              client,
              item,
              hashed: prepared.get(item.id),
              onHashed: (result) => {
                item = result.item;
              },
              clientUploadId: `sync-${identity.slice(0, 64)}`,
              installationId,
              albumId: scope.mapping?.targetAlbumId,
              collisionPolicy: profile.collisionPolicy,
              shouldContinueHash,
              shouldContinue: async () => {
                if (!shouldContinue()) return 'cancel';
                return (await constraints.allowed(profile)) ? 'continue' : 'suspend';
              },
              onProgress: (progress) => {
                void progress;
              },
            });
            completed += 1;
            await updateDeviceMediaSyncProgressNotification({
              phase: 'uploading',
              current: completed,
              total: items.length,
              scopeCurrent: scopes.findIndex((candidate) => candidate.id === scope.id) + 1,
              scopeTotal: scopes.length,
            });
            if (transfer.outcome === 'committed') {
              if (!transfer.mediaId) throw new Error('errors.deviceMediaSyncFailed');
              await cacheVerifiedDeviceMediaItems([
                {
                  installationId,
                  accountId: profile.accountId,
                  serverId: profile.serverId,
                  item: transfer.hashed.item,
                  mediaId: transfer.mediaId,
                  receiptId: transfer.receiptId,
                  placedAlbumIds: scope.mapping && transfer.placement === 'placed' ? [scope.mapping.targetAlbumId] : [],
                  placementMappingIds: scope.mapping && transfer.placement === 'placed' ? [scope.mapping.id] : [],
                },
              ]);
              return {
                item: transfer.hashed.item,
                status: 'uploaded',
                result: transfer.deduplicated ? 'deduplicated' : 'uploaded',
                placement: transfer.placement,
                collisionAction: transfer.collisionAction,
                mediaId: transfer.mediaId,
                receiptId: transfer.receiptId,
              };
            }
            if (transfer.outcome === 'suspended') return { item, status: 'suspended' };
            if (transfer.outcome === 'canceled') return { item, status: 'canceled' };
            return {
              item,
              status: 'skipped',
              result: 'excluded',
              collisionAction: transfer.collisionAction,
            };
          } catch (error) {
            if (!shouldContinue()) return { item, status: 'canceled' };
            console.error('Headless device media upload failed', error);
            return { item, status: 'failed', error: 'errors.deviceMediaSyncFailed' };
          }
        });
        const uncertain = batch.filter((entry) => entry.status !== 'uploaded').map((entry) => entry.item);
        if (uncertain.length) await reconcileUnconfirmedUploads(profile, uncertain);
        return batch;
      },
      onScopeComplete: async (scope, index, result) => {
        if (scope.mapping) profile = recordDeviceMediaSyncScope(profile, scope.mapping.id, result);
        runtime = {
          ...runtime,
          mappingIndex: index + 1,
          summary: accumulateSyncRunSummary(runtime.summary, result.summary),
          error: result.error,
        };
        if (!persistHeadlessState(profile, runtime)) throw new Error('errors.deviceMediaSyncPersist');
      },
    });
  } catch (error) {
    console.error('Headless device media sync failed', error);
    runtime = {
      ...runtime,
      status: 'failed',
      error: error instanceof Error ? error.message : 'errors.deviceMediaSyncFailed',
    };
    profile = { ...profile, activeRunId: null };
    await clearDeviceMediaSyncProgressNotification();
    return persistHeadlessState(profile, runtime);
  }

  if (!runnerResult.completed) {
    if (runnerResult.waiting) {
      runtime = { ...runtime, status: 'waiting', error: null, summary: runnerResult.summary };
      await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
      return persistHeadlessState(profile, runtime);
    }
    await clearDeviceMediaSyncProgressNotification();
    return true;
  }

  const failed = runnerResult.summary.failed > 0 || runnerResult.summary.attention > 0;
  profile = {
    ...profile,
    activeRunId: null,
    pendingRequested: readProfile().pendingRequested,
    lastResult: runnerResult.summary,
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
  const [baseline, setBaseline] = useState<DeviceMediaSyncContextType['baseline']>();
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
      const measurement = resumed ? undefined : startDeviceMediaBaseline();
      setBaseline(undefined);
      setProfile(nextProfile);
      uploads.resumeRun(runId, measurement);
      setRuntime(
        resumed
          ? { ...runtimeRef.current, status: 'running', error: null }
          : { ...emptyRuntime('running'), startedAt: now }
      );

      const server = boundServer();
      if (!server || !current.personalGroupId) return false;
      let runnerResult;
      try {
        runnerResult = await runDeviceMediaSync({
          baseline: measurement,
          client: server.client,
          installationId: await getDeviceMediaInstallationId(),
          profile: current,
          runId,
          startScopeIndex: runtimeRef.current.mappingIndex,
          initialSummary: runtimeRef.current.summary,
          shouldContinue: () =>
            generation === stopGeneration.current &&
            profileRef.current.enabled &&
            profileRef.current.activeRunId === runId,
          canContinue: constraintsAllowed,
          onStatusesUpdated: (ids) => publishDeviceMediaStatuses(current, ids),
          onPlacementChanged: () => uploads.refreshGallery(current),
          onScopeStart: async (_scope, index, total) => {
            syncRuntime((value) => ({
              ...value,
              mappingIndex: index,
              batchId: null,
              status: 'running',
              error: null,
            }));
            await updateDeviceMediaSyncProgressNotification({
              phase: 'scanning',
              scopeCurrent: index + 1,
              scopeTotal: total,
            });
          },
          uploadBatch: async (items, scope, prepared) => {
            const batchId = uploads.startUploads(
              items,
              { serverId: current.serverId, albumId: scope.mapping?.targetAlbumId },
              {
                runId,
                mappingId: scope.id,
                accountId: current.accountId,
                prepared,
                profileRevision: current.revision,
                collisionPolicy: current.collisionPolicy,
              }
            );
            syncRuntime((value) => ({ ...value, batchId }));
            if (!batchId) return [];
            const batch = await uploads.waitForBatch(batchId);
            return batch.map((item): DeviceMediaSyncUploadResult => ({
              item: item.deviceItem,
              status: item.status,
              error: item.error,
              placement: item.placement,
              collisionAction: item.collisionAction,
              result: item.result,
              mediaId: item.mediaId,
              receiptId: item.receiptId,
            }));
          },
          onScopeComplete: (scope, index, result) => {
            const mapping = scope.mapping;
            if (mapping) syncProfile((value) => recordDeviceMediaSyncScope(value, mapping.id, result));
            syncRuntime((value) => ({
              ...value,
              mappingIndex: index + 1,
              batchId: null,
              summary: result.summary ? accumulateSyncRunSummary(value.summary, result.summary) : value.summary,
              error: result.error,
            }));
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'errors.deviceMediaSyncFailed';
        syncProfile((value) => ({ ...value, activeRunId: null }));
        syncRuntime((value) => ({
          ...value,
          status: 'failed',
          batchId: null,
          error: message,
          summary: accumulateSyncRunSummary(value.summary, { failed: 1, attention: 1 }),
        }));
        await clearDeviceMediaSyncProgressNotification();
        return false;
      }

      if (!runnerResult.completed) {
        if (runnerResult.waiting) {
          syncRuntime((value) => ({
            ...value,
            status: 'waiting',
            summary: runnerResult.summary,
            error: 'errors.deviceMediaSyncTargetUnavailable',
          }));
          await updateDeviceMediaSyncProgressNotification({ phase: 'waiting' });
        }
        return false;
      }
      const failed = runnerResult.summary.failed > 0 || runnerResult.summary.attention > 0;
      if (measurement && !failed && generation === stopGeneration.current) setBaseline(measurement.finish());
      syncProfile((value) => ({
        ...value,
        activeRunId: null,
        pendingRequested: value.pendingRequested,
        lastResult: runnerResult.summary,
      }));
      syncRuntime((value) => ({
        ...value,
        status: failed ? 'failed' : 'complete',
        mappingIndex: 0,
        batchId: null,
        summary: runnerResult.summary,
      }));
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
    if (targetChanged) setBaseline(undefined);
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
  }, [boundServer, uploads.restored]);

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
      if (state === 'active') {
        constraints.reset();
        // A separate headless runtime may have committed while this one was suspended.
        uploads.refreshGallery(profileRef.current);
      }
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
        baseline,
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
