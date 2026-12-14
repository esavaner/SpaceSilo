import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { readDeviceMediaPermission, requestDeviceMediaPermission } from '@/lib/device-media-library';
import { deviceMediaRequest, DeviceMediaUnavailable } from '@/lib/device-media-request';
import { claimSyncExecution, type SyncExecution } from '@/lib/device-media-sync-execution';
import { createSyncRetry, sameSyncRun, syncDue, syncUploadId, watchConstraint } from '@/lib/device-media-sync-policy';
import { ClientStatus } from '@/api/_client';
import { CoreApiClient } from '@/api/core.client';
import { startDeviceMediaBaseline, type DeviceMediaBaseline } from '@/lib/device-media-baseline';
import { readAppDocumentTextSync, writeAppDocumentText } from '@/lib/document-store';
import { createId } from '@/utils/common';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { shouldAutoRequestDeviceMediaPermission } from '@/utils/device-media-status';
import {
  cacheVerifiedDeviceMediaItems,
  placementKey,
  reconcileUnconfirmedUploads,
} from '@/utils/device-media-status-cache';
import { storage } from '@/utils/storage';
import {
  startSyncRun,
  advanceSyncDeadline,
  bumpSyncProfileRevision,
  canEnableDeviceMediaSync,
  DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID,
  coalesceSyncRequest,
  createDefaultSyncProfile,
  createEmptySyncRunSummary,
  createSyncMapping,
  getNextSyncDeadline,
  interruptRestoredRun,
  parsePersistedSyncProfile,
  serializeSyncProfile,
  type DeviceMediaSyncProfile,
  type DeviceMediaSyncRunStatus,
  type SyncMapping,
} from '@/utils/device-media-sync-state';
import {
  beginSyncExecution,
  endSyncExecution,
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
  limitedExecution?: boolean;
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
  baseline?: ReturnType<DeviceMediaBaseline['finish']> & { windows: ReturnType<DeviceMediaBaseline['windows']> };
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
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

const emptyRuntime = (status: DeviceMediaSyncRunStatus = 'idle'): DeviceMediaSyncRuntime => ({
  status,
  startedAt: null,
  mappingIndex: 0,
  runId: null,
  activity: 'scanning',
  summary: createEmptySyncRunSummary(),
  error: null,
});

const canceledRuntime = (runtime: DeviceMediaSyncRuntime): DeviceMediaSyncRuntime => {
  const { summary } = runtime;
  return {
    ...runtime,
    status: 'canceled',
    summary: { ...summary, pending: 0, canceled: summary.canceled + summary.pending },
  };
};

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
  limitedExecution: Platform.OS === 'ios',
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

const readRuntime = (profile: DeviceMediaSyncProfile): DeviceMediaSyncRuntime => {
  const raw = readAppDocumentTextSync(RUNTIME_FILENAME);
  if (!raw) return emptyRuntime();
  try {
    const value = JSON.parse(raw) as Partial<DeviceMediaSyncRuntime>;
    if (!value || typeof value.status !== 'string') return emptyRuntime();
    // Older clients saved an empty completion on disable or a change of destination.
    if (value.status === 'complete') {
      if (!profile.lastRunAt || !profile.lastResult) return emptyRuntime();
      if (profile.lastResult.failed || profile.lastResult.attention) value.status = 'failed';
    }
    return {
      ...emptyRuntime(),
      ...interruptRestoredRun(value),
      summary: { ...createEmptySyncRunSummary(), ...value.summary },
    };
  } catch (error) {
    console.error('Failed to restore device media sync runtime', error);
    return emptyRuntime();
  }
};

const writeStore = <T,>(filename: string, value: T, serialize: (value: T) => string = JSON.stringify) =>
  writeAppDocumentText(filename, serialize(value));

const watchWifi = (changed: (allowed: boolean) => void) => {
  const network = loadNetwork();
  const onWifi = (state: Awaited<ReturnType<typeof network.getNetworkStateAsync>>) =>
    state.isConnected === true && state.type === network.NetworkStateType.WIFI;
  return watchConstraint(
    (update) => network.addNetworkStateListener((state) => update(onWifi(state))),
    async () => onWifi(await network.getNetworkStateAsync()),
    changed
  );
};

const watchCharging = (changed: (allowed: boolean) => void) => {
  const battery = loadBattery();
  const charging = (state: Awaited<ReturnType<typeof battery.getBatteryStateAsync>>) =>
    state === battery.BatteryState.CHARGING || state === battery.BatteryState.FULL;
  return watchConstraint(
    (update) => battery.addBatteryStateListener(({ batteryState }) => update(charging(batteryState))),
    async () => charging(await battery.getBatteryStateAsync()),
    changed
  );
};

const createSyncConstraintMonitor = (changed: (allowed: boolean) => void) => {
  let wifi: ReturnType<typeof watchWifi> | undefined;
  let charging: ReturnType<typeof watchCharging> | undefined;
  return {
    async allowed(profile: DeviceMediaSyncProfile, fresh = false) {
      if (Platform.OS === 'web' || Platform.isTV) return false;
      const [wifiAllowed, chargingAllowed] = await Promise.all([
        profile.wifiOnly ? (wifi ??= watchWifi(changed)).check(fresh) : true,
        profile.chargingOnly ? (charging ??= watchCharging(changed)).check(fresh) : true,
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

async function runHeadlessDeviceMediaSync(): Promise<boolean> {
  const controller = new AbortController();
  const execution = await claimSyncExecution(createId(), true, () => controller.abort());
  if (!execution) return true;
  const constraints = createSyncConstraintMonitor((allowed) => {
    if (!allowed) controller.abort();
  });
  try {
    return await syncHeadless(constraints, controller);
  } finally {
    constraints.reset();
    await execution.release();
  }
}

async function syncHeadless(
  constraints: ReturnType<typeof createSyncConstraintMonitor>,
  controller: AbortController
): Promise<boolean> {
  let profile = readProfile();
  let runtime = readRuntime(profile);
  // Reconnect and notifications can yield to a foreground cancellation or profile edit.
  let saved = serializeSyncProfile(profile);
  const persist = () => {
    if (serializeSyncProfile(readProfile()) !== saved) return false;
    if (!writeStore(PROFILE_FILENAME, profile, serializeSyncProfile)) return false;
    saved = serializeSyncProfile(profile);
    return writeStore(RUNTIME_FILENAME, runtime);
  };
  const now = Date.now();
  if (!syncDue(profile, now)) {
    await clearDeviceMediaSyncProgressNotification();
    return true;
  }
  if (!(await constraints.allowed(profile))) {
    runtime = await restoreWaitingProgress(profile, runtime);
    await updateDeviceMediaSyncProgressNotification(runtime);
    return persist();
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
    return persist();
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
  const connected = await deviceMediaRequest(() => client.reconnect(), controller.signal).catch(() => false);
  if (!connected || client.account?.id !== profile.accountId || !personalGroupId) {
    runtime = await restoreWaitingProgress(profile, runtime, 'errors.deviceMediaSyncTargetUnavailable');
    await updateDeviceMediaSyncProgressNotification(runtime);
    return persist();
  }

  const runId = profile.activeRunId ?? createId();
  profile = startSyncRun(profile, runId, now, runtime.runId && runtime.runId !== runId ? null : runtime.startedAt);
  runtime = beginRuntime(profile, runtime);
  if (!persist()) return false;

  const installationId = await getDeviceMediaInstallationId();
  const shouldContinue = () => sameSyncRun(readProfile(), profile);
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
      signal: controller.signal,
      canContinue: async () =>
        !controller.signal.aborted && client.account?.id === profile.accountId && (await constraints.allowed(profile)),
      onScopeStart: (scope, index) => {
        if (scope.mapping) profile = recordDeviceMediaSyncScope(profile, scope.id);
        runtime = { ...runtime, mappingIndex: index };
        if (!persist()) throw new Error('errors.deviceMediaSyncPersist');
      },
      uploadBatch: async (items, scope, prepared, workers, placedVersions) => {
        const upload = async (item: (typeof items)[number]): Promise<DeviceMediaSyncUploadResult> => {
          if (controller.signal.aborted) return { item, status: 'suspended' };
          try {
            const transfer = await transferDeviceMediaItem({
              automatic: true,
              runId,
              client,
              item,
              hashed: prepared.get(item.id),
              onHashed: (result) => {
                item = result.item;
              },
              clientUploadId: syncUploadId(runId, profile.revision, scope.id, item),
              installationId,
              albumId: scope.mapping?.targetAlbumId,
              placedVersion: placedVersions.get(item.id),
              collisionPolicy: profile.collisionPolicy,
              shouldContinueHash,
              signal: controller.signal,
              shouldContinue: async () => {
                if (!shouldContinue()) return 'cancel';
                return client.account?.id === profile.accountId && (await constraints.allowed(profile))
                  ? 'continue'
                  : 'suspend';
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
                  creationKey: transfer.creationKey,
                  placedAlbumIds: scope.mapping && transfer.placement === 'placed' ? [scope.mapping.targetAlbumId] : [],
                  placementMappingIds:
                    scope.mapping && transfer.placement === 'placed'
                      ? [placementKey(scope.mapping.id, scope.mapping.targetAlbumId)]
                      : [],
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
            if (controller.signal.aborted || error instanceof DeviceMediaUnavailable) {
              controller.abort();
              return { item, status: 'suspended' };
            }
            return { item, status: 'failed', error: 'errors.deviceMediaSyncFailed' };
          }
        };
        const batch = await runDeviceMediaUploadBatch(
          items,
          async (item) => {
            const outcome = await upload(item);
            if (shouldContinue()) await progress.record([outcome]);
            return outcome;
          },
          workers
        );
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
        if (!persist()) throw new Error('errors.deviceMediaSyncPersist');
      },
    });
  } catch (error) {
    if (!shouldContinue()) return false;
    if (controller.signal.aborted || error instanceof DeviceMediaUnavailable) {
      runtime = waitingRuntime(profile, runtime);
      await updateDeviceMediaSyncProgressNotification(runtime);
      return persist();
    }
    runtime = {
      ...runtime,
      status: 'failed',
      error:
        error instanceof Error && error.message === 'errors.deviceMediaSyncPersist'
          ? 'errors.deviceMediaSyncPersist'
          : 'errors.deviceMediaSyncFailed',
    };
    profile = { ...profile, activeRunId: null, lastResult: runtime.summary };
    await clearDeviceMediaSyncProgressNotification();
    return persist();
  }

  if (!shouldContinue()) return false;
  if (!runnerResult.completed) {
    if (runnerResult.waiting) {
      runtime = waitingRuntime(profile, runtime, runnerResult.waitingError);
      await updateDeviceMediaSyncProgressNotification(runtime);
      return persist();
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
  return persist();
}

const DeviceMediaSyncContext = createContext<DeviceMediaSyncContextType | undefined>(undefined);

export const DeviceMediaSyncProvider = ({ children }: { children: ReactNode }) => {
  const router = useRouter();
  useEffect(() => listenForSyncNotification(() => router.navigate('/sync')), [router]);
  const { servers, allServers, isLoading } = useServerContext();
  const uploads = useDeviceMediaUpload();

  const [profile, setProfileState] = useState<DeviceMediaSyncProfile>(() => readProfile());
  const [runtime, setRuntimeState] = useState<DeviceMediaSyncRuntime>(() => readRuntime(profile));
  const [baseline, setBaseline] = useState<DeviceMediaSyncContextType['baseline']>();
  const probe = useRef<{ runId: string; measurement: DeviceMediaBaseline } | null>(null);
  const [restored, setRestored] = useState(false);
  const profileRef = useRef(profile);
  const rediscoverRun = useRef(profile.activeRunId);
  const foregroundOnlyRun = useRef<string | null>(null);
  const runtimeRef = useRef(runtime);
  const running = useRef<Promise<boolean> | null>(null);
  const stopGeneration = useRef(0);
  const attempt = useRef<AbortController | null>(null);
  const runRef = useRef<(scheduled?: boolean) => Promise<boolean>>(async () => false);
  const cancelRef = useRef(() => {});
  const [retry] = useState(() =>
    createSyncRetry(() => {
      if (!running.current && syncDue(profileRef.current)) void runRef.current();
    })
  );
  const [constraints] = useState(() =>
    createSyncConstraintMonitor((allowed) => {
      if (!allowed) attempt.current?.abort();
      retry.change(allowed);
    })
  );

  const setRuntime = useCallback((next: DeviceMediaSyncRuntime) => {
    const previous = runtimeRef.current;
    // Progress is already durable in SQLite. Persist lifecycle boundaries
    // immediately, even when React cannot render another frame.
    if (
      (previous.status !== next.status ||
        previous.runId !== next.runId ||
        previous.mappingIndex !== next.mappingIndex ||
        previous.error !== next.error) &&
      !writeStore(RUNTIME_FILENAME, next)
    )
      next = { ...next, error: 'errors.deviceMediaSyncPersist' };
    runtimeRef.current = next;
    setRuntimeState(next);
  }, []);

  const setProfile = useCallback(
    (next: DeviceMediaSyncProfile) => {
      if (!writeStore(PROFILE_FILENAME, next, serializeSyncProfile)) {
        setRuntime({ ...runtimeRef.current, error: 'errors.deviceMediaSyncPersist' });
        attempt.current?.abort();
        return;
      }
      profileRef.current = next;
      setProfileState(next);
    },
    [setRuntime]
  );

  const restoreRun = useCallback(() => {
    const stored = readProfile();
    rediscoverRun.current = stored.activeRunId;
    const runtime = readRuntime(stored);
    profileRef.current = stored;
    runtimeRef.current = runtime;
    setProfileState(stored);
    setRuntimeState(runtime);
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

  const run = (scheduled = false) => {
    if (running.current) return scheduled ? Promise.resolve(true) : running.current;
    if (!scheduled && AppState.currentState !== 'active') return Promise.resolve(false);
    retry.begin();
    const controller = new AbortController();
    attempt.current = controller;
    let started = false;
    let interrupted = false;
    let busy = false;
    let policyBlocked = false;
    let execution: SyncExecution | null = null;
    const operation = (async () => {
      if (!uploads.restored || (isLoading && !boundServer())) return false;
      execution = await claimSyncExecution(createId(), scheduled, (cancel, delayedMs) => {
        if (controller.signal.aborted) return;
        if (started && !profileRef.current.activeRunId) return;
        if (cancel) return cancelRef.current();
        interrupted = true;
        rediscoverRun.current = profileRef.current.activeRunId;
        // Android can reject promotion after accepting the service intent.
        // A visible retry must not continually request the same rejected service.
        if (!scheduled && Platform.OS === 'android' && AppState.currentState === 'active')
          foregroundOnlyRun.current = profileRef.current.activeRunId;
        probe.current?.measurement.pause('osWaiting', delayedMs);
        controller.abort();
        if (profileRef.current.activeRunId) {
          setRuntime({
            ...runtimeRef.current,
            status: 'interrupted',
            activity: 'waiting',
            error: 'deviceMedia.sync.executionPaused',
          });
        }
      });
      if (!execution) {
        busy = true;
        return true;
      }
      if (controller.signal.aborted) return false;
      if (probe.current && runtimeRef.current.status === 'interrupted') probe.current.measurement.pause();
      // Another runtime can finish or advance the run while we wait for ownership.
      if (serializeSyncProfile(readProfile()) !== serializeSyncProfile(profileRef.current)) restoreRun();
      const current = profileRef.current;
      if (!syncDue(current)) return true;
      const eligible = await constraints.allowed(current, true);
      policyBlocked = !eligible;
      if (current !== profileRef.current || interrupted) return false;
      // The signed-in list excludes connections whose launch reconnect failed.
      const target = allServers.find((candidate) => candidate.id === current.serverId);
      if (eligible && target?.client.status === ClientStatus.ERROR) {
        await deviceMediaRequest(() => target.client.reconnect(), controller.signal).catch(() => false);
      }
      const server = boundServer();
      const allowed = server && current.personalGroupId && eligible && !controller.signal.aborted;
      if (current !== profileRef.current || interrupted) return false;
      if (!allowed) {
        const waiting = await restoreWaitingProgress(
          current,
          runtimeRef.current,
          server || target?.client.status === ClientStatus.ERROR ? undefined : 'errors.deviceMediaSyncTargetUnavailable'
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
      const measurement = resumed
        ? probe.current?.runId === runId
          ? probe.current.measurement
          : undefined
        : startDeviceMediaBaseline();
      probe.current = measurement ? { runId, measurement } : null;
      measurement?.resume();
      setBaseline(undefined);
      setProfile(nextProfile);
      const initial = beginRuntime(nextProfile, previous);
      if (resumed && previous.status === 'waiting') initial.status = 'retrying';
      setRuntime(initial);
      const shouldContinue = () =>
        generation === stopGeneration.current && sameSyncRun(profileRef.current, nextProfile);
      // Requeueing a suspended item says nothing about reachability. Wait
      // for a verification result, acknowledged chunk or transfer outcome.
      const acknowledged = () => {
        if (controller.signal.aborted || !shouldContinue() || runtimeRef.current.status !== 'retrying') return;
        retry.reset();
        const next = syncRuntime((runtime) => ({ ...runtime, status: 'running' }));
        void updateDeviceMediaSyncProgressNotification(next);
      };
      let runnerResult;
      try {
        if (!shouldContinue()) return false;
        const installationId = await getDeviceMediaInstallationId();
        if (!shouldContinue()) return false;
        const progress = await openSyncProgress(nextProfile, installationId, runId, (value) => {
          if (!shouldContinue() || interrupted) return;
          const next = syncRuntime((runtime) => ({ ...runtime, ...value }));
          void updateDeviceMediaSyncProgressNotification(next);
        });
        if (!shouldContinue() || interrupted) return false;
        syncRuntime((value) => ({ ...value, summary: progress.summary }));
        if (!scheduled && !controller.signal.aborted) {
          const extended =
            foregroundOnlyRun.current !== runId &&
            (await beginSyncExecution(execution, runtimeRef.current).catch(() => false));
          if (!extended && AppState.currentState === 'background') execution.interrupt(false);
          if (!extended && !controller.signal.aborted) syncRuntime((value) => ({ ...value, limitedExecution: true }));
        }
        if (!shouldContinue() || interrupted) return false;
        if (controller.signal.aborted) {
          setRuntime(waitingRuntime(nextProfile, runtimeRef.current));
          return false;
        }
        const resumedUploads = await uploads.resumeRun(
          { runId, progress, controller, acknowledged, baseline: measurement },
          rediscoverRun.current === runId
        );
        if (!shouldContinue() || interrupted) return false;
        if (!resumedUploads) {
          const waiting = waitingRuntime(profileRef.current, runtimeRef.current);
          setRuntime(waiting);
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
          signal: controller.signal,
          canContinue: async () =>
            !controller.signal.aborted && boundServer()?.client === server.client && (await constraintsAllowed()),
          onStatusesUpdated: (ids) => {
            acknowledged();
            publishDeviceMediaStatuses(current, ids);
          },
          onPlacementChanged: () => uploads.refreshGallery(current),
          onScopeStart: (scope, index) => {
            if (!shouldContinue()) return;
            if (scope.mapping) syncProfile((value) => recordDeviceMediaSyncScope(value, scope.id));
            syncRuntime((value) => ({ ...value, mappingIndex: index }));
          },
          uploadBatch: async (items, scope, prepared, _workers, placedVersions) => {
            const batchId = uploads.startUploads(
              items,
              { serverId: current.serverId, albumId: scope.mapping?.targetAlbumId },
              {
                runId,
                mappingId: scope.id,
                placedVersions,
                accountId: current.accountId,
                prepared,
                profileRevision: current.revision,
                collisionPolicy: current.collisionPolicy,
              }
            );
            if (!batchId) throw new DeviceMediaUnavailable();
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
        if (!shouldContinue() || interrupted) return false;
        if (controller.signal.aborted || error instanceof DeviceMediaUnavailable) {
          setRuntime(waitingRuntime(profileRef.current, runtimeRef.current));
          return false;
        }
        syncProfile((value) => ({ ...value, activeRunId: null, lastResult: runtimeRef.current.summary }));
        syncRuntime((value) => ({
          ...value,
          status: 'failed',
          error: 'errors.deviceMediaSyncFailed',
        }));
        await clearDeviceMediaSyncProgressNotification();
        return false;
      }

      if (!shouldContinue() || interrupted) return false;
      if (!runnerResult.completed) {
        if (runnerResult.waiting) {
          const waiting = waitingRuntime(profileRef.current, runtimeRef.current, runnerResult.waitingError);
          setRuntime(waiting);
        }
        return false;
      }
      const failed = runnerResult.summary.failed > 0 || runnerResult.summary.attention > 0;
      if (measurement && !failed && generation === stopGeneration.current)
        setBaseline({ ...measurement.finish(), windows: measurement.windows() });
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
    running.current = operation.finally(async () => {
      if (interrupted) await clearDeviceMediaSyncProgressNotification();
      if (execution) await endSyncExecution(execution).catch(() => undefined);
      uploads.releaseRun();
      running.current = null;
      attempt.current = null;
      if (busy) {
        if (!scheduled) retry.waiting();
      } else if (interrupted && syncDue(profileRef.current)) {
        if (AppState.currentState === 'active') retry.change(true);
      } else if (runtimeRef.current.status === 'waiting' && syncDue(profileRef.current)) {
        probe.current?.measurement.pause();
        if (started) void updateDeviceMediaSyncProgressNotification(runtimeRef.current);
        retry.waiting(policyBlocked);
      } else if (started && profileRef.current.pendingRequested) {
        void runRef.current();
      } else {
        probe.current = null;
        retry.reset();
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
      if (current.enabled || !canEnableDeviceMediaSync(current) || !boundServer()) {
        return;
      }
      try {
        const permission = await readDeviceMediaPermission();
        if (shouldAutoRequestDeviceMediaPermission(permission)) await requestDeviceMediaPermission();
      } catch {
        syncRuntime((runtime) => ({ ...runtime, error: 'errors.deviceMediaPermission' }));
        return;
      }
      await ensureDeviceMediaSyncNotificationPermission();
      if (current !== profileRef.current || !boundServer()) return;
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
    constraints.reset();
    if (current.activeRunId) uploads.cancelRun(current.activeRunId);
    uploads.cancelAutomatic();
    stopGeneration.current += 1;
    attempt.current?.abort();
    retry.reset();
    setProfile({
      ...current,
      enabled: false,
      pendingRequested: false,
      activeRunId: null,
      nextRunAt: null,
      mappings: current.mappings.map((mapping) => ({ ...mapping, status: 'disabled' })),
    });
    // Detach the disabled queue without replacing a finished run's outcome.
    const runtime = runtimeRef.current;
    if (current.activeRunId) setRuntime({ ...canceledRuntime(runtime), runId: null });
    else if (['complete', 'failed', 'canceled'].includes(runtime.status)) setRuntime({ ...runtime, runId: null });
    else setRuntime(emptyRuntime());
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
      attempt.current?.abort();
      uploads.cancelMapping(mappingId);
      const removedIndex = profileRef.current.mappings.indexOf(mapping) + 1;
      if (removedIndex < runtimeRef.current.mappingIndex) {
        syncRuntime((runtime) => ({ ...runtime, mappingIndex: runtime.mappingIndex - 1 }));
      }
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
    rediscoverRun.current = null;
    uploads.retryItem(id, true);
    syncProfile((value) => ({ ...value, activeRunId: runId }));
    void runRef.current();
  };

  const cancelRun = () => {
    const runId = profileRef.current.activeRunId;
    if (runId) uploads.cancelRun(runId);
    stopGeneration.current += 1;
    attempt.current?.abort();
    retry.reset();
    syncProfile((value) => ({
      ...value,
      activeRunId: null,
      pendingRequested: false,
      nextRunAt: advanceSyncDeadline(value.nextRunAt, Date.now(), value.intervalMinutes).nextRunAt,
    }));
    setRuntime(canceledRuntime(runtimeRef.current));
    void clearDeviceMediaSyncProgressNotification();
  };
  cancelRef.current = cancelRun;

  // An unrelated connection update must not bypass a pending server retry.
  const boundClient = boundServer()?.client;
  useEffect(() => {
    setRestored(true);
    if (!uploads.restored) return;
    const timer = setTimeout(() => {
      const current = profileRef.current;
      if (syncDue(current) && (runtimeRef.current.status !== 'waiting' || boundClient)) {
        void runRef.current();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [boundClient, isLoading, uploads.restored]);

  useEffect(
    () => () => {
      constraints.reset();
      retry.reset();
      attempt.current?.abort();
    },
    [constraints, retry]
  );
  useEffect(() => {
    if (profile.activeRunId && !boundServer()) attempt.current?.abort();
  }, [profile.activeRunId, boundServer]);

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
    backgroundRunner = async () => runRef.current(AppState.currentState !== 'active');
    return () => {
      backgroundRunner = null;
    };
  }, []);

  useEffect(() => {
    uploads.setAutomaticEligibility(async (item) => {
      const current = profileRef.current;
      const automatic = item.automatic;
      return Boolean(
        automatic &&
        current.enabled &&
        current.activeRunId === automatic.runId &&
        current.serverId === item.serverId &&
        current.accountId === item.accountId &&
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
    if (!restored || !profile.enabled) return;
    const sampleActiveRun = () => {
      const currentAttempt = attempt.current;
      if (!currentAttempt || !profileRef.current.activeRunId) return;
      void constraints.allowed(profileRef.current, true).then((allowed) => {
        if (!allowed) currentAttempt.abort();
      });
    };
    const timer = setInterval(() => {
      sampleActiveRun();
      if (AppState.currentState !== 'active') return;
      if (
        !profileRef.current.activeRunId &&
        profileRef.current.nextRunAt &&
        profileRef.current.nextRunAt <= Date.now()
      ) {
        syncProfile(coalesceSyncRequest);
      }
      if (
        !running.current &&
        !retry.pending &&
        (profileRef.current.pendingRequested ||
          (profileRef.current.activeRunId && ['waiting', 'interrupted'].includes(runtimeRef.current.status)))
      ) {
        void runRef.current();
      }
    }, 30_000);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        constraints.reset();
        sampleActiveRun();
        // A separate headless runtime may have committed while this one was suspended.
        if (!running.current) restoreRun();
        uploads.refreshGallery(profileRef.current);
      }
      if (state === 'active' && syncDue(profileRef.current)) {
        void runRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [constraints, profile.enabled, restored, restoreRun, retry, syncProfile]);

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
