import { Platform } from 'react-native';
import { ClientStatus } from '@/api/_client';
import { CoreApiClient } from '@/api/core.client';
import { deviceMediaRequest, DeviceMediaUnavailable } from '@/lib/device-media-request';
import { claimSyncExecution } from '@/lib/device-media-sync-execution';
import { syncUploadId, watchConstraint } from '@/lib/device-media-sync-policy';
import {
  clearDeviceMediaSyncProgressNotification,
  updateDeviceMediaSyncProgressNotification,
} from '@/lib/device-media-sync-notifications';
import { createId } from '@/utils/common';
import { storage } from '@/utils/storage';
import type { DeviceMediaSyncProfile } from '@/utils/device-media-sync-state';
import { cacheCommittedUpload, reconcileUnconfirmedUploads } from '@/utils/device-media-status-cache';
import {
  runDeviceMediaUploadBatch,
  transferDeviceMediaItem,
  type DeviceMediaSyncRunnerOptions,
  type DeviceMediaSyncUploadResult,
} from '@/lib/device-media-sync-runner';
import { executeSyncAttempt, type SyncRun } from './device-media-sync-attempt';
import { createSyncStore, readSyncState } from './device-media-sync-store';

const loadBattery = (): typeof import('expo-battery') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-battery') as typeof import('expo-battery');
};

const loadNetwork = (): typeof import('expo-network') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-network') as typeof import('expo-network');
};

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

export const createSyncConstraintMonitor = (changed: (allowed: boolean) => void) => {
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

async function reconnect(profile: DeviceMediaSyncProfile, signal: AbortSignal) {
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
  if (!connection) return;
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

  if (await deviceMediaRequest(() => client.reconnect(), signal).catch(() => false)) return client;
  if (client.status === ClientStatus.ERROR) return 'offline' as const;
}

async function prepareHeadlessUploads(run: SyncRun): Promise<DeviceMediaSyncRunnerOptions['uploadBatch']> {
  const {
    client,
    installationId,
    profile,
    progress,
    controller,
    runId,
    shouldContinue,
    shouldContinueHash,
    canContinue,
  } = run;
  return async (items, scope, prepared, workers, placedVersions) => {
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
            return (await canContinue()) ? 'continue' : 'suspend';
          },
        });
        if (transfer.outcome === 'committed') {
          await cacheCommittedUpload(
            profile,
            installationId,
            transfer,
            scope.mapping?.targetAlbumId,
            scope.mapping?.id
          );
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
        return { item, status: 'failed', error: 'sync.failed' };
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
  };
}

export async function runHeadlessDeviceMediaSync(): Promise<boolean> {
  const controller = new AbortController();
  const store = createSyncStore(readSyncState());
  const execution = await claimSyncExecution(createId(), true, (cancel) => {
    controller.abort();
    if (cancel) store.cancel();
    else store.interrupt();
  });
  if (!execution) return true;
  const constraints = createSyncConstraintMonitor((allowed) => {
    if (!allowed) controller.abort();
  });
  try {
    if (controller.signal.aborted) return true;
    store.restore();
    const outcome = await executeSyncAttempt({
      store,
      controller,
      allowed: constraints.allowed,
      connect: (profile) => reconnect(profile, controller.signal),
      prepareUploads: prepareHeadlessUploads,
      notify: updateDeviceMediaSyncProgressNotification,
    });
    if (outcome !== 'waiting' && outcome !== 'blocked' && store.current())
      await clearDeviceMediaSyncProgressNotification();
    return outcome !== 'stopped' || controller.signal.aborted;
  } finally {
    constraints.reset();
    await execution.release();
  }
}
