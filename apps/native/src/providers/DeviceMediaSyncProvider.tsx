import { createContext, useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useRequiredContext } from '../hooks/useRequiredContext';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { deviceMediaRequest } from '@/lib/device-media-request';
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
  createSyncMapping,
  getNextSyncDeadline,
  type DeviceMediaSyncProfile,
  type SyncMappingInput,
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
  'serverId' | 'accountId' | 'personalShelfId' | 'intervalMinutes' | 'wifiOnly' | 'chargingOnly' | 'collisionPolicy'
>;

function useSyncState() {
  const router = useRouter();
  useEffect(() => listenForSyncNotification(() => router.navigate('/sync')), [router]);
  const { servers, allServers, isLoading } = useServerContext();
  const uploads = useDeviceMediaUpload();

  const [{ profile, runtime }, publish] = useState(readSyncState);
  const [store] = useState(() => createSyncStore({ profile, runtime }, publish));
  const [baseline, setBaseline] = useState<
    ReturnType<DeviceMediaBaseline['finish']> & { windows: ReturnType<DeviceMediaBaseline['windows']> }
  >();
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
    const previous = store.profile;
    store.restore();
    rediscoverRun.current = store.profile.activeRunId;
    // A headless runtime can commit items without changing an active run's profile.
    if (previous.activeRunId || store.profile.activeRunId || previous.lastRunAt !== store.profile.lastRunAt)
      uploads.galleryRefresh.flush(store.profile, true);
  }, [store, uploads.galleryRefresh]);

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
        onPlacementChanged: () => uploads.galleryRefresh.schedule(current),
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
          return uploads.prepareUploads(run, rediscoverRun.current === run.runId);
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
      settings.personalShelfId !== current.personalShelfId;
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

  const addMapping = async (input: SyncMappingInput) => {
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
    const { profile } = store;
    const index = profile.mappings.findIndex((mapping) => mapping.id === mappingId);
    if (index < 0 || (profile.enabled && profile.mappings[index].status !== 'attention')) return false;
    const next = { ...profile, mappings: profile.mappings.filter((mapping) => mapping.id !== mappingId) };
    if (profile.enabled) {
      attempt.current?.abort();
      uploads.cancelMapping(mappingId);
      // The library is always scope zero.
      if (index + 1 < store.runtime.mappingIndex) {
        setRuntime({ ...store.runtime, mappingIndex: store.runtime.mappingIndex - 1 });
      }
    }
    setProfile(profile.enabled ? next : bumpSyncProfileRevision(next));
    return true;
  };

  const syncNow = async () => {
    if (!store.profile.enabled) return;
    setProfile({ ...store.profile, pendingRequested: true });
    if (!running.current) await runRef.current();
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
    setProfile({ ...store.profile, activeRunId: runId });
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
        setProfile({ ...store.profile, pendingRequested: true });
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
        if (!running.current) restoreRun();
      }
      if (state === 'active' && syncDue(store.profile)) {
        void runRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [constraints, profile.enabled, restored, restoreRun, retry, setProfile, store]);

  return {
    baseline,
    profile,
    runtime,
    saveSettings,
    setEnabled,
    addMapping,
    removeMapping,
    syncNow,
    retryUpload,
    cancelRun,
  };
}

const DeviceMediaSyncContext = createContext<ReturnType<typeof useSyncState> | null>(null);
export const useDeviceMediaSync = () => useRequiredContext(DeviceMediaSyncContext, 'DeviceMediaSyncProvider');

export function DeviceMediaSyncProvider({ children }: PropsWithChildren) {
  const value = useSyncState();
  return <DeviceMediaSyncContext value={value}>{children}</DeviceMediaSyncContext>;
}
