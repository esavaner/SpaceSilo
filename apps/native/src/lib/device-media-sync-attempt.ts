import type { CoreApiClient } from '@/api/core.client';
import { createId } from '@/utils/common';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { recordDeviceMediaSyncScope, type DeviceMediaSyncBatchResult } from '@/utils/device-media-sync-run';
import { startSyncRun, type DeviceMediaSyncProfile, type DeviceMediaSyncScope } from '@/utils/device-media-sync-state';
import { DeviceMediaUnavailable } from '@/lib/device-media-request';
import { sameSyncRun, syncDue } from '@/lib/device-media-sync-policy';
import { openSyncProgress, type SyncProgressTracker } from '@/lib/device-media-sync-progress';
import { runDeviceMediaSync, type DeviceMediaSyncRunnerOptions } from '@/lib/device-media-sync-runner';
import type { DeviceMediaBaseline } from './device-media-baseline';
import { emptyRuntime, type DeviceMediaSyncRuntime, type SyncStore } from './device-media-sync-store';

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

export type SyncRun = Pick<
  DeviceMediaSyncRunnerOptions,
  | 'profile'
  | 'client'
  | 'runId'
  | 'installationId'
  | 'baseline'
  | 'shouldContinue'
  | 'canContinue'
  | 'shouldContinueHash'
> & {
  controller: AbortController;
  progress: SyncProgressTracker;
  acknowledged: () => void;
};

type Attempt = {
  store: SyncStore;
  controller: AbortController;
  allowed: (profile: DeviceMediaSyncProfile, fresh?: boolean) => Promise<boolean>;
  connect: (profile: DeviceMediaSyncProfile) => Promise<CoreApiClient | 'offline' | undefined>;
  connected?: (client: CoreApiClient) => boolean;
  onStart?: (runId: string, resumed: boolean) => DeviceMediaBaseline | undefined;
  prepareUploads: (run: SyncRun) => Promise<DeviceMediaSyncRunnerOptions['uploadBatch'] | null>;
  onAcknowledged?: () => void;
  notify: (runtime: DeviceMediaSyncRuntime) => Promise<void>;
  onStatusesUpdated?: (ids: string[]) => void;
  onPlacementChanged?: () => void;
};

export async function executeSyncAttempt(options: Attempt) {
  const { store, controller, allowed, notify } = options;
  const { profile, runtime } = store;
  if (!syncDue(profile)) return 'idle';
  const eligible = await allowed(profile, true);
  if (store.profile !== profile || !store.current()) return 'stopped';
  const client = eligible && !controller.signal.aborted ? await options.connect(profile) : undefined;
  if (store.profile !== profile || !store.current() || controller.signal.aborted) return 'stopped';

  const wait = async (error?: string) => {
    const waiting = waitingRuntime(store.profile, store.runtime, error);
    if (!store.save({ runtime: waiting })) return 'stopped';
    await notify(waiting);
    return eligible ? 'waiting' : 'blocked';
  };
  if (
    client &&
    client !== 'offline' &&
    client.account?.syncReviewId &&
    client.account.syncReviewId !== profile.syncReviewId
  ) {
    store.save({
      profile: { ...profile, enabled: false, pendingRequested: false, activeRunId: null, nextRunAt: null },
      runtime: { ...emptyRuntime(), error: 'sync.recoveryReview' },
    });
    return 'idle';
  }
  if (!client || client === 'offline' || client.account?.id !== profile.accountId || !profile.personalShelfId) {
    if (profile.activeRunId && runtime.status === 'interrupted') {
      const progress = await openSyncProgress(profile, await getDeviceMediaInstallationId(), profile.activeRunId);
      if (store.profile !== profile || controller.signal.aborted || !store.current()) return 'stopped';
      if (!store.save({ runtime: { ...runtime, summary: progress.summary, runId: profile.activeRunId } }))
        return 'stopped';
    }
    return wait(eligible && client !== 'offline' ? 'sync.signIn' : undefined);
  }

  const runId = profile.activeRunId ?? createId();
  const resumed = Boolean(profile.activeRunId);
  const binding = startSyncRun(profile, runId, Date.now(), runtime.runId === runId ? runtime.startedAt : null);
  const baseline = options.onStart?.(runId, resumed);
  const initial: DeviceMediaSyncRuntime = {
    ...(runtime.runId === runId ? runtime : emptyRuntime()),
    runId,
    startedAt: binding.lastRunAt,
    status: resumed && runtime.status === 'waiting' ? 'retrying' : 'running',
    activity: 'scanning',
    error: null,
  };
  if (!store.save({ profile: binding, runtime: initial })) return 'stopped';
  const shouldContinue = () => sameSyncRun(store.profile, binding) && store.runtime.status !== 'interrupted';
  const canContinue = async () =>
    !controller.signal.aborted &&
    (await allowed(binding)) &&
    !controller.signal.aborted &&
    client.account?.id === binding.accountId &&
    (!client.account.syncReviewId || client.account.syncReviewId === binding.syncReviewId) &&
    (options.connected?.(client) ?? true) &&
    shouldContinue() &&
    store.current();
  // Sample the saved profile during long reads. Always recheck at transfer boundaries.
  let nextCheck = 0;
  const shouldContinueHash = () => {
    if (!shouldContinue()) return false;
    const now = performance.now();
    if (now < nextCheck) return true;
    if (!store.current()) return false;
    nextCheck = now + 100;
    return true;
  };
  const publish = (next: DeviceMediaSyncRuntime) => {
    if (!shouldContinue() || controller.signal.aborted) return;
    if (store.save({ runtime: next })) void notify(next);
    else controller.abort();
  };
  const acknowledged = () => {
    if (store.runtime.status !== 'retrying' || !shouldContinue() || controller.signal.aborted) return;
    options.onAcknowledged?.();
    publish({ ...store.runtime, status: 'running' });
  };
  const checkpoint = (scope: DeviceMediaSyncScope, index: number, result?: DeviceMediaSyncBatchResult) => {
    if (!shouldContinue() || controller.signal.aborted) return;
    const saved = store.save({
      profile: scope.mapping ? recordDeviceMediaSyncScope(store.profile, scope.id, result) : store.profile,
      runtime: result
        ? { ...store.runtime, mappingIndex: index + 1, error: result.error }
        : { ...store.runtime, mappingIndex: index },
    });
    if (!saved) controller.abort();
  };
  const finish = (outcome: 'complete' | 'failed', summary = store.runtime.summary) => {
    const failed = outcome === 'failed' || summary.failed > 0 || summary.attention > 0;
    const saved = store.save({
      profile: { ...store.profile, activeRunId: null, lastResult: summary },
      runtime: {
        ...store.runtime,
        summary,
        status: failed ? 'failed' : 'complete',
        error: outcome === 'failed' ? 'sync.failed' : store.runtime.error,
      },
    });
    return saved ? outcome : 'stopped';
  };
  try {
    const installationId = await getDeviceMediaInstallationId();
    if (!shouldContinue()) return 'stopped';
    const progress = await openSyncProgress(binding, installationId, runId, (value) =>
      publish({ ...store.runtime, ...value })
    );
    if (!shouldContinue() || !store.current()) return 'stopped';
    store.save({ runtime: { ...store.runtime, summary: progress.summary } });
    const run = {
      profile: binding,
      runId,
      client,
      installationId,
      controller,
      progress,
      acknowledged,
      baseline,
      shouldContinue,
      shouldContinueHash,
      canContinue,
    };
    if (controller.signal.aborted) return wait();
    const uploadBatch = await options.prepareUploads(run);
    if (!shouldContinue()) return 'stopped';
    if (!uploadBatch || controller.signal.aborted) return wait();
    const result = await runDeviceMediaSync({
      ...run,
      signal: controller.signal,
      startScopeIndex: store.runtime.mappingIndex,
      uploadBatch,
      onStatusesUpdated: (ids) => {
        if (!shouldContinue()) return;
        acknowledged();
        options.onStatusesUpdated?.(ids);
      },
      onPlacementChanged: options.onPlacementChanged,
      onScopeStart: checkpoint,
      onScopeComplete: checkpoint,
    });
    if (!shouldContinue()) return 'stopped';
    if (controller.signal.aborted || result.waiting) return wait(result.waitingError);
    return result.completed ? finish('complete', result.summary) : 'stopped';
  } catch (error) {
    if (!shouldContinue()) return 'stopped';
    if (controller.signal.aborted || error instanceof DeviceMediaUnavailable) return wait();
    return finish('failed');
  }
}
