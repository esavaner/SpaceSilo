import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { deviceMediaRequest, DeviceMediaUnavailable } from '@/lib/device-media-request';
import { claimSyncExecution, type SyncExecution } from '@/lib/device-media-sync-execution';
import { createSyncRetry, syncDue } from '@/lib/device-media-sync-policy';
import { ClientStatus } from '@/api/_client';
import { startDeviceMediaBaseline, type DeviceMediaBaseline } from '@/lib/device-media-baseline';
import { createId } from '@/utils/common';
import { createSyncConstraintMonitor } from '../lib/device-media-sync-background';
import { attachSyncRunner, scheduleDeviceMediaSync } from '../lib/device-media-sync-task';
import { executeSyncAttempt } from '../lib/device-media-sync-attempt';
import {
  canceledRuntime,
  createSyncStore,
  emptyRuntime,
  readSyncState,
  type DeviceMediaSyncRuntime,
} from '../lib/device-media-sync-store';
import {
  bumpSyncProfileRevision,
  canEnableDeviceMediaSync,
  coalesceSyncRequest,
  createSyncMapping,
  getNextSyncDeadline,
  type DeviceMediaSyncProfile,
  type SyncMapping,
} from '@/utils/device-media-sync-state';
import {
  beginSyncExecution,
  endSyncExecution,
  clearDeviceMediaSyncProgressNotification,
  listenForSyncNotification,
  updateDeviceMediaSyncProgressNotification,
} from '@/lib/device-media-sync-notifications';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useServerContext } from '@/providers/ServerProvider';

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

const DeviceMediaSyncContext = createContext<DeviceMediaSyncContextType | undefined>(undefined);

export const DeviceMediaSyncProvider = ({ children }: { children: ReactNode }) => {
  const router = useRouter();
  useEffect(() => listenForSyncNotification(() => router.navigate('/sync')), [router]);
  const { servers, allServers, isLoading } = useServerContext();
  const uploads = useDeviceMediaUpload();

  const [{ profile, runtime }, publish] = useState(readSyncState);
  const [store] = useState(() => createSyncStore({ profile, runtime }, publish));
  const [baseline, setBaseline] = useState<DeviceMediaSyncContextType['baseline']>();
  const probe = useRef<{ runId: string; measurement: DeviceMediaBaseline } | null>(null);
  const [restored, setRestored] = useState(false);
  const rediscoverRun = useRef(profile.activeRunId);
  const foregroundOnlyRun = useRef<string | null>(null);
  const running = useRef<Promise<boolean> | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const runRef = useRef<(scheduled?: boolean) => Promise<boolean>>(async () => false);
  const cancelRef = useRef(() => {});
  const [retry] = useState(() =>
    createSyncRetry(() => {
      if (!running.current && syncDue(store.profile)) void runRef.current();
    })
  );
  const [constraints] = useState(() =>
    createSyncConstraintMonitor((allowed) => {
      if (!allowed) attempt.current?.abort();
      retry.change(allowed);
    })
  );

  const setRuntime = useCallback(
    (runtime: DeviceMediaSyncRuntime) => {
      if (!store.save({ runtime })) attempt.current?.abort();
    },
    [store]
  );

  const setProfile = useCallback(
    (profile: DeviceMediaSyncProfile) => {
      if (!store.save({ profile })) attempt.current?.abort();
    },
    [store]
  );

  const restoreRun = useCallback(() => {
    store.restore();
    rediscoverRun.current = store.profile.activeRunId;
  }, [store]);

  const syncProfile = useCallback(
    (update: (current: DeviceMediaSyncProfile) => DeviceMediaSyncProfile) => {
      const next = update(store.profile);
      setProfile(next);
      return next;
    },
    [setProfile, store]
  );

  const boundServer = useCallback(() => {
    const current = store.profile;
    return servers.find(
      (server) =>
        server.id === current.serverId &&
        server.client.status === ClientStatus.LOGGED_IN &&
        server.client.account?.id === current.accountId
    );
  }, [servers, store]);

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
        if (started && !store.profile.activeRunId) return;
        if (cancel) return cancelRef.current();
        interrupted = true;
        rediscoverRun.current = store.profile.activeRunId;
        // Android can reject promotion after accepting the service intent.
        // A visible retry must not continually request the same rejected service.
        if (!scheduled && Platform.OS === 'android' && AppState.currentState === 'active')
          foregroundOnlyRun.current = store.profile.activeRunId;
        probe.current?.measurement.pause('osWaiting', delayedMs);
        controller.abort();
        store.interrupt();
      });
      if (!execution) {
        busy = true;
        return true;
      }
      if (controller.signal.aborted) return false;
      if (probe.current && store.runtime.status === 'interrupted') probe.current.measurement.pause();
      // Another runtime can finish or advance the run while we wait for ownership.
      if (!store.current()) restoreRun();
      const current = store.profile;
      const outcome = await executeSyncAttempt({
        store,
        controller,
        allowed: constraints.allowed,
        connect: async (profile) => {
          const target = allServers.find((candidate) => candidate.id === profile.serverId);
          if (target?.client.status === ClientStatus.ERROR)
            await deviceMediaRequest(() => target.client.reconnect(), controller.signal).catch(() => false);
          return boundServer()?.client ?? (target?.client.status === ClientStatus.ERROR ? 'offline' : undefined);
        },
        connected: (client) => boundServer()?.client === client,
        notify: updateDeviceMediaSyncProgressNotification,
        onAcknowledged: retry.reset,
        onStart: (runId, resumed) => {
          started = true;
          const measurement = resumed
            ? probe.current?.runId === runId
              ? probe.current.measurement
              : undefined
            : startDeviceMediaBaseline();
          probe.current = measurement ? { runId, measurement } : null;
          measurement?.resume();
          setBaseline(undefined);
          return measurement;
        },
        onStatusesUpdated: (ids) => publishDeviceMediaStatuses(current, ids),
        onPlacementChanged: () => uploads.refreshGallery(current),
        prepareUploads: async (run) => {
          if (!scheduled && execution) {
            const extended =
              foregroundOnlyRun.current !== run.runId &&
              (await beginSyncExecution(execution, store.runtime).catch(() => false));
            if (!extended && AppState.currentState === 'background') execution.interrupt(false);
            if (!controller.signal.aborted)
              setRuntime({ ...store.runtime, limitedExecution: !extended || Platform.OS === 'ios' });
          }
          if (controller.signal.aborted || !run.shouldContinue()) return null;
          if (!(await uploads.resumeRun(run, rediscoverRun.current === run.runId))) return null;
          const { runId } = run;
          return async (items, scope, prepared, _workers, placedVersions) => {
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
            return batch.map((item) => ({
              item: item.deviceItem,
              status: item.status,
              error: item.error,
              placement: item.placement,
              collisionAction: item.collisionAction,
              result: item.result,
              mediaId: item.mediaId,
              receiptId: item.receiptId,
            }));
          };
        },
      });
      policyBlocked = outcome === 'blocked';
      if (outcome === 'stopped' && !store.current()) restoreRun();
      if (outcome === 'complete' || outcome === 'failed') {
        const measurement = probe.current?.measurement;
        if (measurement && store.runtime.status === 'complete')
          setBaseline({ ...measurement.finish(), windows: measurement.windows() });
        await clearDeviceMediaSyncProgressNotification();
      }
      return outcome === 'idle' || outcome === 'complete';
    })();
    running.current = operation.finally(async () => {
      if (interrupted) await clearDeviceMediaSyncProgressNotification();
      if (execution) await endSyncExecution(execution).catch(() => undefined);
      uploads.releaseRun();
      running.current = null;
      attempt.current = null;
      if (busy) {
        if (!scheduled) retry.waiting();
      } else if (interrupted && syncDue(store.profile)) {
        if (AppState.currentState === 'active') retry.change(true);
      } else if (store.runtime.status === 'waiting' && syncDue(store.profile)) {
        probe.current?.measurement.pause();
        if (started) void updateDeviceMediaSyncProgressNotification(store.runtime);
        retry.waiting(policyBlocked);
      } else if (started && store.profile.pendingRequested && store.runtime.error !== 'sync.saveFailed') {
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
    if (store.profile.enabled) return false;
    uploads.cancelAutomatic();
    const current = store.profile;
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
    const current = store.profile;
    if (enabled) {
      if (current.enabled || !canEnableDeviceMediaSync(current) || !boundServer()) {
        return;
      }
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
    const runtime = store.runtime;
    if (current.activeRunId) setRuntime({ ...canceledRuntime(runtime), runId: null });
    else if (['complete', 'failed', 'canceled'].includes(runtime.status)) setRuntime({ ...runtime, runId: null });
    else setRuntime(emptyRuntime());
    void clearDeviceMediaSyncProgressNotification();
  };

  const addMapping = async (
    input: Pick<SyncMapping, 'sourceAlbumId' | 'sourceAlbumTitle' | 'targetAlbumId' | 'targetAlbumName'>
  ) => {
    if (store.profile.enabled) return false;
    const mapping = createSyncMapping({ ...input, status: 'disabled' }, store.profile.revision + 1);
    setProfile(
      bumpSyncProfileRevision({
        ...store.profile,
        mappings: [...store.profile.mappings, mapping],
      })
    );
    return true;
  };

  const removeMapping = async (mappingId: string) => {
    const mapping = store.profile.mappings.find((candidate) => candidate.id === mappingId);
    if (!mapping || (store.profile.enabled && mapping.status !== 'attention')) return false;
    if (store.profile.enabled) {
      attempt.current?.abort();
      uploads.cancelMapping(mappingId);
      const removedIndex = store.profile.mappings.indexOf(mapping) + 1;
      if (removedIndex < store.runtime.mappingIndex) {
        setRuntime({ ...store.runtime, mappingIndex: store.runtime.mappingIndex - 1 });
      }
      setProfile({
        ...store.profile,
        mappings: store.profile.mappings.filter((candidate) => candidate.id !== mappingId),
      });
      return true;
    }
    setProfile(
      bumpSyncProfileRevision({
        ...store.profile,
        mappings: store.profile.mappings.filter((mapping) => mapping.id !== mappingId),
      })
    );
    return true;
  };

  const syncNow = async () => {
    if (!store.profile.enabled || running.current) {
      if (store.profile.enabled) syncProfile(coalesceSyncRequest);
      return;
    }
    syncProfile(coalesceSyncRequest);
    await runRef.current();
  };

  const retryUpload = (id: string) => {
    const item = uploads.items.find((entry) => entry.id === id);
    const current = store.profile;
    if (
      !current.enabled ||
      !item?.automatic ||
      item.status !== 'failed' ||
      item.automatic.runId !== store.runtime.runId ||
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
    const runId = store.profile.activeRunId;
    if (runId) uploads.cancelRun(runId);
    attempt.current?.abort();
    retry.reset();
    store.cancel();
    void clearDeviceMediaSyncProgressNotification();
  };
  cancelRef.current = cancelRun;

  // An unrelated connection update must not bypass a pending server retry.
  const boundClient = boundServer()?.client;
  useEffect(() => {
    setRestored(true);
    if (!uploads.restored) return;
    const timer = setTimeout(() => {
      const current = store.profile;
      if (syncDue(current) && (store.runtime.status !== 'waiting' || boundClient)) {
        void runRef.current();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [boundClient, isLoading, uploads.restored, store]);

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
    if (!restored) return;
    void scheduleDeviceMediaSync(profile.enabled, profile.intervalMinutes).catch((error) =>
      console.error('Failed to update device media background task', error)
    );
  }, [profile.enabled, profile.intervalMinutes, restored]);

  useEffect(() => attachSyncRunner(() => runRef.current(AppState.currentState !== 'active')), []);

  useEffect(() => {
    if (!profile.enabled || (!profile.activeRunId && !profile.pendingRequested && !running.current)) {
      void clearDeviceMediaSyncProgressNotification();
    }
  }, [profile.enabled, profile.activeRunId, profile.pendingRequested]);

  useEffect(() => {
    if (!restored || !profile.enabled) return;
    const sampleActiveRun = () => {
      const currentAttempt = attempt.current;
      if (!currentAttempt || !store.profile.activeRunId) return;
      void constraints.allowed(store.profile, true).then((allowed) => {
        if (!allowed) currentAttempt.abort();
      });
    };
    const timer = setInterval(() => {
      sampleActiveRun();
      if (AppState.currentState !== 'active') return;
      if (!store.profile.activeRunId && store.profile.nextRunAt && store.profile.nextRunAt <= Date.now()) {
        syncProfile(coalesceSyncRequest);
      }
      if (
        !running.current &&
        !retry.pending &&
        (store.profile.pendingRequested ||
          (store.profile.activeRunId && ['waiting', 'interrupted'].includes(store.runtime.status)))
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
        uploads.refreshGallery(store.profile);
      }
      if (state === 'active' && syncDue(store.profile)) {
        void runRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [constraints, profile.enabled, restored, restoreRun, retry, syncProfile, store]);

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
