import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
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
  startSyncRun,
  bumpSyncProfileRevision,
  canEnableDeviceMediaSync,
  DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID,
  coalesceSyncRequest,
  createDefaultSyncProfile,
  createEmptySyncRunSummary,
  createSyncMapping,
  getNextSyncDeadline,
  parsePersistedSyncProfile,
  serializeSyncProfile,
  type DeviceMediaSyncProfile,
  type DeviceMediaSyncRunStatus,
  type SyncMapping,
} from '@/utils/device-media-sync-state';
import {
  clearDeviceMediaSyncProgressNotification,
  ensureDeviceMediaSyncNotificationPermission,
  listenForSyncNotification,
  updateDeviceMediaSyncProgressNotification,
} from '@/lib/device-media-sync-notifications';
import { openSyncProgress, type SyncProgress } from '@/lib/device-media-sync-progress';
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

type DeviceMediaSyncRuntime = SyncProgress & {
  status: DeviceMediaSyncRunStatus;
  startedAt: number | null;
  mappingIndex: number;
  runId: string | null;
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
  retryUpload: (id: string) => void;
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
  runId: null,
  activity: 'scanning',
  summary: createEmptySyncRunSummary(),
  error: null,
});

const waitingRuntime = (
  profile: DeviceMediaSyncProfile,
  runtime: DeviceMediaSyncRuntime,
  error: string | null = null
): DeviceMediaSyncRuntime => ({
  ...(profile.activeRunId && runtime.runId === profile.activeRunId ? runtime : emptyRuntime()),
  status: 'waiting',
  activity: 'waiting',
  error,
});

const beginRuntime = (profile: DeviceMediaSyncProfile, runtime: DeviceMediaSyncRuntime): DeviceMediaSyncRuntime => ({
  ...(runtime.runId === profile.activeRunId ? runtime : emptyRuntime()),
  runId: profile.activeRunId,
  startedAt: profile.lastRunAt,
  status: 'running',
  activity: 'scanning',
  error: null,
});

async function restoreWaitingProgress(
  profile: DeviceMediaSyncProfile,
  runtime: DeviceMediaSyncRuntime,
  error?: string
) {
  const waiting = waitingRuntime(profile, runtime, error);
  if (profile.activeRunId && runtime.status === 'interrupted') {
    const progress = await openSyncProgress(profile, await getDeviceMediaInstallationId(), profile.activeRunId);
    waiting.summary = progress.summary;
    waiting.runId = profile.activeRunId;
  }
  return waiting;
}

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
      summary: { ...createEmptySyncRunSummary(), ...value.summary },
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
  if (!profile.enabled || !due) {
    await clearDeviceMediaSyncProgressNotification();
    return true;
  }
  if (!(await constraints.allowed(profile))) {
    runtime = await restoreWaitingProgress(profile, runtime);
    await updateDeviceMediaSyncProgressNotification(runtime);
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
    runtime = await restoreWaitingProgress(profile, runtime, 'errors.deviceMediaSyncTargetUnavailable');
    await updateDeviceMediaSyncProgressNotification(runtime);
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
    runtime = await restoreWaitingProgress(profile, runtime, 'errors.deviceMediaSyncTargetUnavailable');
    await updateDeviceMediaSyncProgressNotification(runtime);
    return persistHeadlessState(profile, runtime);
  }

  const runId = profile.activeRunId ?? createId();
  profile = startSyncRun(profile, runId, now, runtime.runId && runtime.runId !== runId ? null : runtime.startedAt);
  runtime = beginRuntime(profile, runtime);
  if (!persistHeadlessState(profile, runtime)) return false;

  const installationId = await getDeviceMediaInstallationId();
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
    const progress = await openSyncProgress(profile, installationId, runId, (value) => {
      runtime = { ...runtime, ...value };
      void updateDeviceMediaSyncProgressNotification(value);
    });
    runtime = { ...runtime, summary: progress.summary };
    runnerResult = await runDeviceMediaSync({
      client,
      installationId,
      profile,
      runId,
      startScopeIndex: runtime.mappingIndex,
      progress,
      shouldContinue,
      shouldContinueHash,
      canContinue: () => constraints.allowed(profile),
      onScopeStart: (_scope, index) => {
        runtime = { ...runtime, mappingIndex: index };
        if (!persistHeadlessState(profile, runtime)) throw new Error('errors.deviceMediaSyncPersist');
      },
      uploadBatch: async (items, scope, prepared) => {
        const upload = async (item: (typeof items)[number]): Promise<DeviceMediaSyncUploadResult> => {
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
        };
        const batch = await runDeviceMediaUploadBatch(items, async (item) => {
          const outcome = await upload(item);
          if (shouldContinue()) await progress.record([outcome]);
          return outcome;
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
          error: result.error,
        };
        if (!persistHeadlessState(profile, runtime)) throw new Error('errors.deviceMediaSyncPersist');
      },
    });
  } catch (error) {
    console.error('Headless device media sync failed', error);
    if (!shouldContinue()) return false;
    runtime = {
      ...runtime,
      status: 'failed',
      error: error instanceof Error ? error.message : 'errors.deviceMediaSyncFailed',
    };
    profile = { ...profile, activeRunId: null, lastResult: runtime.summary };
    await clearDeviceMediaSyncProgressNotification();
    return persistHeadlessState(profile, runtime);
  }

  if (!shouldContinue()) return false;
  if (!runnerResult.completed) {
    if (runnerResult.waiting) {
      runtime = waitingRuntime(profile, runtime);
      await updateDeviceMediaSyncProgressNotification(runtime);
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
  runtime = { ...runtime, status: failed ? 'failed' : 'complete', summary: runnerResult.summary };
  await clearDeviceMediaSyncProgressNotification();
  return persistHeadlessState(profile, runtime);
}

const DeviceMediaSyncContext = createContext<DeviceMediaSyncContextType | undefined>(undefined);

export const DeviceMediaSyncProvider = ({ children }: { children: ReactNode }) => {
  const router = useRouter();
  useEffect(() => listenForSyncNotification(() => router.navigate('/sync')), [router]);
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
      const server = boundServer();
      const allowed = server && current.personalGroupId && (await constraintsAllowed());
      if (current !== profileRef.current) return false;
      if (!allowed) {
        const waiting = await restoreWaitingProgress(
          current,
          runtimeRef.current,
          server ? undefined : 'errors.deviceMediaSyncTargetUnavailable'
        );
        if (current !== profileRef.current) return false;
        setRuntime(waiting);
        await updateDeviceMediaSyncProgressNotification(waiting);
        return false;
      }

      const resumed = Boolean(current.activeRunId);
      const runId = current.activeRunId ?? createId();
      const now = Date.now();
      const generation = ++stopGeneration.current;
      const previous = runtimeRef.current;
      const nextProfile = startSyncRun(
        current,
        runId,
        now,
        previous.runId && previous.runId !== runId ? null : previous.startedAt
      );
      started = true;
      const measurement = resumed ? undefined : startDeviceMediaBaseline();
      setBaseline(undefined);
      setProfile(nextProfile);
      setRuntime(beginRuntime(nextProfile, runtimeRef.current));
      const shouldContinue = () =>
        generation === stopGeneration.current && profileRef.current.enabled && profileRef.current.activeRunId === runId;
      let runnerResult;
      try {
        const installationId = await getDeviceMediaInstallationId();
        if (!shouldContinue()) return false;
        const progress = await openSyncProgress(nextProfile, installationId, runId, (value) => {
          if (!shouldContinue()) return;
          syncRuntime((runtime) => ({ ...runtime, ...value }));
          void updateDeviceMediaSyncProgressNotification(value);
        });
        if (!shouldContinue()) return false;
        syncRuntime((value) => ({ ...value, summary: progress.summary }));
        const resumedUploads = await uploads.resumeRun(runId, progress, measurement);
        if (!shouldContinue()) return false;
        if (!resumedUploads) {
          const waiting = waitingRuntime(profileRef.current, runtimeRef.current);
          setRuntime(waiting);
          await updateDeviceMediaSyncProgressNotification(waiting);
          return false;
        }
        runnerResult = await runDeviceMediaSync({
          baseline: measurement,
          client: server.client,
          installationId,
          profile: nextProfile,
          runId,
          startScopeIndex: runtimeRef.current.mappingIndex,
          progress,
          shouldContinue,
          canContinue: constraintsAllowed,
          onStatusesUpdated: (ids) => publishDeviceMediaStatuses(current, ids),
          onPlacementChanged: () => uploads.refreshGallery(current),
          onScopeStart: (_scope, index) => {
            if (shouldContinue()) syncRuntime((value) => ({ ...value, mappingIndex: index }));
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
            if (!shouldContinue()) return;
            const mapping = scope.mapping;
            if (mapping) syncProfile((value) => recordDeviceMediaSyncScope(value, mapping.id, result));
            syncRuntime((value) => ({
              ...value,
              mappingIndex: index + 1,
              error: result.error,
            }));
          },
        });
      } catch (error) {
        if (!shouldContinue()) return false;
        const message = error instanceof Error ? error.message : 'errors.deviceMediaSyncFailed';
        syncProfile((value) => ({ ...value, activeRunId: null, lastResult: runtimeRef.current.summary }));
        syncRuntime((value) => ({
          ...value,
          status: 'failed',
          error: message,
        }));
        await clearDeviceMediaSyncProgressNotification();
        return false;
      }

      if (!shouldContinue()) return false;
      if (!runnerResult.completed) {
        if (runnerResult.waiting) {
          const waiting = waitingRuntime(profileRef.current, runtimeRef.current);
          setRuntime(waiting);
          await updateDeviceMediaSyncProgressNotification(waiting);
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
        summary: runnerResult.summary,
      }));
      await clearDeviceMediaSyncProgressNotification();
      return true;
    })();
    running.current = operation.finally(() => {
      uploads.releaseRun();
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
    if (targetChanged) {
      setBaseline(undefined);
      changed.lastRunAt = null;
      changed.lastResult = null;
      setRuntime(emptyRuntime());
    }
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

  const retryUpload = (id: string) => {
    const item = uploads.items.find((entry) => entry.id === id);
    const current = profileRef.current;
    if (
      !current.enabled ||
      !item?.automatic ||
      item.status !== 'failed' ||
      item.automatic.runId !== runtimeRef.current.runId ||
      item.automatic.profileRevision !== current.revision ||
      item.serverId !== current.serverId ||
      item.accountId !== current.accountId
    )
      return;
    if (running.current) return;
    const runId = item.automatic.runId;
    uploads.retryItem(id, true);
    syncProfile((value) => ({ ...value, activeRunId: runId }));
    void runRef.current();
  };

  const cancelRun = () => {
    const runId = profileRef.current.activeRunId;
    if (runId) uploads.cancelRun(runId);
    stopGeneration.current += 1;
    syncProfile((value) => ({ ...value, activeRunId: null, pendingRequested: false }));
    const { summary } = runtimeRef.current;
    setRuntime({
      ...runtimeRef.current,
      status: 'canceled',
      summary: { ...summary, pending: 0, canceled: summary.canceled + summary.pending },
    });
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
    if (!profile.enabled || (!profile.activeRunId && !profile.pendingRequested && !running.current)) {
      void clearDeviceMediaSyncProgressNotification();
    }
  }, [profile.enabled, profile.activeRunId, profile.pendingRequested]);

  useEffect(() => {
    if (!restored) return;
    if (!writeStore(PROFILE_FILENAME, profile, serializeSyncProfile)) {
      syncRuntime((value) => ({ ...value, error: 'errors.deviceMediaSyncPersist' }));
    }
  }, [profile, restored, syncRuntime]);

  useEffect(() => {
    if (!restored) return;
    if (!writeStore(RUNTIME_FILENAME, runtimeRef.current)) {
      console.error('Could not save device media sync runtime');
    }
  }, [restored, runtime.status, runtime.runId, runtime.mappingIndex, runtime.error]);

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
        if (!running.current) {
          const current = profileRef.current;
          const stored = readProfile();
          if (
            stored.serverId === current.serverId &&
            stored.accountId === current.accountId &&
            stored.revision === current.revision &&
            stored.enabled &&
            (stored.lastRunAt ?? 0) >= (current.lastRunAt ?? 0)
          ) {
            setProfile(stored);
            setRuntime(readRuntime());
          }
        }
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
  }, [constraints, profile.enabled, restored, setProfile, setRuntime, syncProfile]);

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
        retryUpload,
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
