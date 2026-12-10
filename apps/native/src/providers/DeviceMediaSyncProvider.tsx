import * as BackgroundTask from 'expo-background-task';
import * as Battery from 'expo-battery';
import * as Network from 'expo-network';
import * as TaskManager from 'expo-task-manager';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DEVICE_MEDIA_UPLOAD_CHUNK_MAX, type DeviceMediaUploadStartRequest } from '@repo/shared/common';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { ClientStatus } from '@/api/_client';
import { CoreApiClient } from '@/api/core.client';
import {
  getDeviceMediaManifestRole,
  getDeviceMediaItemSourceIdentity,
  getDeviceMediaSourceId,
  hashDeviceMediaItem,
  listDeviceMediaAlbums,
  listDeviceMediaPage,
  type DeviceMediaItem,
} from '@/lib/device-media-library';
import { createId } from '@/utils/common';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { cacheVerifiedDeviceMediaItems } from '@/utils/device-media-status-cache';
import { storage } from '@/utils/storage';
import {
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
  summarizeDeviceMediaSyncBatch,
  verifyDeviceMediaSyncPlacement,
  type DeviceMediaSyncBatchItem,
} from '@/utils/device-media-sync-run';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';
import { useServerContext } from '@/providers/ServerProvider';

const STORE_DIRECTORY = 'SpaceSilo';
const PROFILE_FILENAME = 'device-media-sync-profile-v1.json';
const RUNTIME_FILENAME = 'device-media-sync-runtime-v1.json';
const BACKGROUND_TASK = 'spacesilo-device-media-sync';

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

type PersistedRuntime = DeviceMediaSyncRuntime;

let backgroundRunner: (() => Promise<boolean>) | null = null;

if (Platform.OS !== 'web' && !Platform.isTV) {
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

const getStoreFile = (filename: string) => {
  const directory = new Directory(Paths.document, STORE_DIRECTORY);
  return { directory, file: new File(directory, filename) };
};

const readProfile = () => {
  if (Platform.OS === 'web') return createDefaultSyncProfile();
  try {
    const { file } = getStoreFile(PROFILE_FILENAME);
    if (!file.exists) return createDefaultSyncProfile();
    return parsePersistedSyncProfile(file.textSync()) ?? createDefaultSyncProfile();
  } catch (error) {
    console.error('Failed to restore device media sync profile', error);
    return createDefaultSyncProfile();
  }
};

const readRuntime = (): DeviceMediaSyncRuntime => {
  if (Platform.OS === 'web') return emptyRuntime();
  try {
    const { file } = getStoreFile(RUNTIME_FILENAME);
    if (!file.exists) return emptyRuntime();
    const value = JSON.parse(file.textSync()) as Partial<PersistedRuntime>;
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

const writeStore = (filename: string, value: unknown, serialize?: (value: unknown) => string) => {
  if (Platform.OS === 'web') return true;
  try {
    const { directory, file } = getStoreFile(filename);
    directory.create({ intermediates: true, idempotent: true });
    file.write(serialize ? serialize(value) : JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`Failed to persist ${filename}`, error);
    return false;
  }
};

const headlessConstraintsAllowed = async (profile: DeviceMediaSyncProfile) => {
  const [network, battery] = await Promise.all([
    profile.wifiOnly ? Network.getNetworkStateAsync() : Promise.resolve(null),
    profile.chargingOnly ? Battery.getPowerStateAsync() : Promise.resolve(null),
  ]);
  if (profile.wifiOnly && (!network?.isConnected || network.type !== Network.NetworkStateType.WIFI)) {
    return false;
  }
  if (
    profile.chargingOnly &&
    battery?.batteryState !== Battery.BatteryState.CHARGING &&
    battery?.batteryState !== Battery.BatteryState.FULL
  ) {
    return false;
  }
  return true;
};

const buildHeadlessStartRequest = async (
  item: DeviceMediaItem,
  targetAlbumId: string | undefined,
  clientUploadId: string,
  installationId: string
) => {
  const hashed = await hashDeviceMediaItem(item);
  if (!hashed.complete) return null;
  const components: DeviceMediaUploadStartRequest['components'] = [];
  for (const componentResult of hashed.componentResults) {
    const component = item.components.find((candidate) => candidate.identity === componentResult.componentId);
    if (!component?.filename || !componentResult.result.sha256 || !componentResult.result.size) return null;
    components.push({
      role: getDeviceMediaManifestRole(component),
      sha256: componentResult.result.sha256,
      filename: component.filename,
      size: componentResult.result.size,
      modifiedAt: component.modificationTime ? new Date(component.modificationTime) : undefined,
    });
  }
  return {
    clientUploadId,
    installationId,
    sourceId: getDeviceMediaSourceId(item),
    assetId: item.platformAssetId,
    components,
    capturedAt: item.creationTime !== null ? new Date(item.creationTime) : undefined,
    albumId: targetAlbumId,
  } satisfies DeviceMediaUploadStartRequest;
};

const writeHeadlessChunk = async (
  component: DeviceMediaItem['components'][number],
  offset: number,
  length: number,
  clientUploadId: string
) => {
  if (!component.uri) throw new Error('deviceMedia.sync.errors.failed');
  const source = new File(component.uri);
  const handle = source.open(FileMode.ReadOnly);
  const temporaryDirectory = new Directory(Paths.cache, STORE_DIRECTORY, 'device-sync-chunks');
  const identity = component.identity.replace(/[^a-z0-9_-]/gi, '_');
  const temporaryFile = new File(temporaryDirectory, `${clientUploadId}-${identity}.chunk`);
  try {
    temporaryDirectory.create({ intermediates: true, idempotent: true });
    handle.offset = offset;
    const bytes = handle.readBytes(length);
    if (!bytes.byteLength) throw new Error('deviceMedia.sync.errors.failed');
    temporaryFile.write(bytes);
    return temporaryFile;
  } finally {
    handle.close();
  }
};

const persistHeadlessState = (profile: DeviceMediaSyncProfile, runtime: DeviceMediaSyncRuntime) => {
  return (
    writeStore(PROFILE_FILENAME, profile, (value) => serializeSyncProfile(value as DeviceMediaSyncProfile)) &&
    writeStore(RUNTIME_FILENAME, runtime)
  );
};

async function runHeadlessDeviceMediaSync(): Promise<boolean> {
  let profile = readProfile();
  let runtime = readRuntime();
  const now = Date.now();
  const due =
    profile.enabled &&
    (profile.activeRunId !== null ||
      profile.pendingRequested ||
      (profile.nextRunAt !== null && profile.nextRunAt <= now));
  if (!profile.enabled || !due) return true;
  if (!(await headlessConstraintsAllowed(profile))) {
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
    runtime = { ...runtime, status: 'waiting', error: 'deviceMedia.sync.errors.targetUnavailable' };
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
    runtime = { ...runtime, status: 'waiting', error: 'deviceMedia.sync.errors.targetUnavailable' };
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
  const targetAlbums = await client.album.findAll({ groupId: personalGroupId });
  const sourceAlbums = await listDeviceMediaAlbums();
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
    if (
      mapping &&
      !latestScopeProfile.mappings.some((candidate) => candidate.id === mapping.id)
    ) {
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
    const targetAlbum = mapping ? targetAlbums.find((album) => album.id === mapping.targetAlbumId) : undefined;
    if (mapping && (!sourceAlbums.albums.some((album) => album.id === mapping.sourceAlbumId) || !targetAlbum)) {
      const error = !sourceAlbums.albums.some((album) => album.id === mapping.sourceAlbumId)
        ? 'deviceMedia.sync.errors.sourceUnavailable'
        : 'deviceMedia.sync.errors.targetAlbumUnavailable';
      profile = {
        ...profile,
        mappings: profile.mappings.map((candidate) =>
          candidate.id === mapping.id ? { ...candidate, status: 'attention', lastError: error } : candidate
        ),
      };
      summary = { ...summary, failed: summary.failed + 1, attention: summary.attention + 1 };
      runtime = { ...runtime, mappingIndex: index + 1, summary, error };
      if (!persistHeadlessState(profile, runtime)) return false;
      continue;
    }

    const items: DeviceMediaItem[] = [];
    let completeScope = true;
    let cursor: string | undefined;
    do {
      const latest = readProfile();
      if (!latest.enabled || latest.activeRunId !== runId || latest.revision !== profile.revision) {
        await clearDeviceMediaSyncProgressNotification();
        return true;
      }
      const page = await listDeviceMediaPage({
        albumId: mapping?.sourceAlbumId,
        cursor,
        limit: 100,
      });
      if (page.error) {
        completeScope = false;
        break;
      }
      if (!page.permission.granted || page.permission.accessPrivileges === 'limited') completeScope = false;
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    const batch: Array<DeviceMediaSyncBatchItem & { sourceIdentity: string; mediaId?: string }> = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex];
      const sourceIdentity = getDeviceMediaItemSourceIdentity(item);
      const latest = readProfile();
      if (!latest.enabled || latest.activeRunId !== runId || latest.revision !== profile.revision) {
        await clearDeviceMediaSyncProgressNotification();
        return true;
      }
      if (!(await headlessConstraintsAllowed(profile))) {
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
      const request = await buildHeadlessStartRequest(
        item,
        mapping && !mapping.placementSourceIds.includes(sourceIdentity) ? mapping.targetAlbumId : undefined,
        clientUploadId,
        installationId
      );
      if (!request) {
        batch.push({
          status: 'failed',
          error: 'deviceMedia.sync.errors.failed',
          sourceIdentity,
        });
        continue;
      }

      try {
        const started = await client.gallery.startDeviceMediaUpload(request);
        if (started.outcome === 'blocked') {
          batch.push({ status: 'skipped', result: 'excluded' as const, sourceIdentity });
          continue;
        }
        if (started.outcome === 'committed') {
          batch.push({
            status: 'uploaded',
            result: 'deduplicated' as const,
            placement: started.placement,
            sourceIdentity,
            mediaId: started.mediaId,
          });
          continue;
        }
        if (started.outcome === 'skipped') {
          batch.push({
            status: 'skipped',
            result: 'excluded' as const,
            collisionAction: profile.collisionPolicy === 'skip' ? ('skip' as const) : undefined,
            sourceIdentity,
          });
          continue;
        }
        if (!started.session) throw new Error('deviceMedia.sync.errors.failed');

        const acknowledged = new Map(
          started.session.components.map((component) => [component.position, component.bytesReceived])
        );
        for (const serverComponent of started.session.components) {
          const localComponent = item.components[serverComponent.position];
          const expected = request.components[serverComponent.position];
          if (!localComponent || !expected) throw new Error('deviceMedia.sync.errors.failed');
          let offset = acknowledged.get(serverComponent.position) ?? 0;
          while (offset < expected.size) {
            if (!(await headlessConstraintsAllowed(profile))) {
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
            const chunk = await writeHeadlessChunk(localComponent, offset, length, clientUploadId);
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
          sourceIdentity,
          mediaId: finalized.mediaId,
        });
      } catch (error) {
        console.error('Headless device media upload failed', error);
        batch.push({
          status: 'failed',
          error: 'deviceMedia.sync.errors.failed',
          sourceIdentity,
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
      batch.flatMap((item, itemIndex) =>
        item.status === 'uploaded' && item.mediaId && items[itemIndex]
          ? [
              {
                accountId: profile.accountId,
                item: items[itemIndex],
                mediaId: item.mediaId,
                serverId: profile.serverId,
              },
            ]
          : []
      )
    );
    const verifiedBatch =
      mapping && targetAlbum
        ? batch.map((item) =>
            verifyDeviceMediaSyncPlacement(
              item,
              targetAlbum.photoIds,
              mapping.placementSourceIds.includes(item.sourceIdentity)
            )
          )
        : batch;
    const result = summarizeDeviceMediaSyncBatch(verifiedBatch, completeScope);
    const placementSourceIds = batch.filter((item) => item.placement === 'placed').map((item) => item.sourceIdentity);
    summary = {
      uploaded: summary.uploaded + result.summary.uploaded,
      deduplicated: summary.deduplicated + result.summary.deduplicated,
      collisionsKept: summary.collisionsKept + result.summary.collisionsKept,
      collisionsSkipped: summary.collisionsSkipped + result.summary.collisionsSkipped,
      failed: summary.failed + result.summary.failed,
      attention: summary.attention + result.summary.attention,
      excluded: summary.excluded + result.summary.excluded,
      canceled: summary.canceled + result.summary.canceled,
    };
    if (mapping) {
      profile = {
        ...profile,
        mappings: profile.mappings.map((candidate) =>
          candidate.id === mapping.id
            ? {
                ...candidate,
                status: result.health,
                lastError: result.error,
                lastVerifiedAt: completeScope ? Date.now() : candidate.lastVerifiedAt,
                placementSourceIds: [...new Set([...candidate.placementSourceIds, ...placementSourceIds])],
              }
            : candidate
        ),
      };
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

  const constraintsAllowed = useCallback(async () => {
    const current = profileRef.current;
    const [network, battery] = await Promise.all([
      current.wifiOnly ? Network.getNetworkStateAsync() : Promise.resolve(null),
      current.chargingOnly ? Battery.getPowerStateAsync() : Promise.resolve(null),
    ]);
    if (current.wifiOnly && (!network?.isConnected || network.type !== Network.NetworkStateType.WIFI)) {
      return false;
    }
    if (
      current.chargingOnly &&
      battery?.batteryState !== Battery.BatteryState.CHARGING &&
      battery?.batteryState !== Battery.BatteryState.FULL
    ) {
      return false;
    }
    return true;
  }, []);

  const runRef = useRef<() => Promise<boolean>>(async () => false);

  const run = () => {
    if (running.current) return running.current;
    let started = false;
    const operation = (async () => {
      const current = profileRef.current;
      if (!current.enabled) return false;
      if (!boundServer()) {
        setRuntime({
          ...runtimeRef.current,
          status: 'waiting',
          error: 'deviceMedia.sync.errors.targetUnavailable',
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
            error: 'deviceMedia.sync.errors.targetUnavailable',
          }));
          return false;
        }

        try {
          if (mapping && !profileRef.current.mappings.some((candidate) => candidate.id === mapping.id)) {
            syncRuntime((value) => ({ ...value, mappingIndex: index + 1 }));
            continue;
          }
          const sourceLibrary = mapping ? await listDeviceMediaAlbums() : null;
          if (mapping && !sourceLibrary?.albums.some((album) => album.id === mapping.sourceAlbumId)) {
            const error = 'deviceMedia.sync.errors.sourceUnavailable';
            syncProfile((value) => ({
              ...value,
              mappings: value.mappings.map((candidate) =>
                candidate.id === mapping.id ? { ...candidate, status: 'attention', lastError: error } : candidate
              ),
            }));
            summary.failed += 1;
            summary.attention += 1;
            syncRuntime((value) => ({ ...value, summary, mappingIndex: index + 1 }));
            continue;
          }
          const targetAlbums = await server.client.album.findAll({ groupId: current.personalGroupId });
          const targetAlbum = mapping ? targetAlbums.find((album) => album.id === mapping.targetAlbumId) : undefined;
          if (mapping && !targetAlbum) {
            const error = 'deviceMedia.sync.errors.targetAlbumUnavailable';
            syncProfile((value) => ({
              ...value,
              mappings: value.mappings.map((candidate) =>
                candidate.id === mapping.id ? { ...candidate, status: 'attention', lastError: error } : candidate
              ),
            }));
            summary.failed += 1;
            summary.attention += 1;
            syncRuntime((value) => ({ ...value, summary, mappingIndex: index + 1 }));
            continue;
          }

          const items = [];
          let completeScope = true;
          let cursor: string | undefined;
          do {
            if (generation !== stopGeneration.current || !profileRef.current.enabled) break;
            const page = await listDeviceMediaPage({ albumId: mapping?.sourceAlbumId, cursor, limit: 100 });
            if (page.error) {
              completeScope = false;
              break;
            }
            if (!page.permission.granted || page.permission.accessPrivileges === 'limited') completeScope = false;
            items.push(...page.items);
            cursor = page.nextCursor ?? undefined;
          } while (cursor);

          if (generation !== stopGeneration.current || !profileRef.current.enabled) break;
          let batchId = runtimeRef.current.batchId;
          if (items.length > 0 && (!resumed || !batchId)) {
            batchId = uploads.startUploads(
              items,
              { serverId: current.serverId, albumId: mapping?.targetAlbumId },
              {
                runId,
                mappingId: scope.id,
                profileRevision: current.revision,
                collisionPolicy: current.collisionPolicy,
                placementSourceIds: mapping?.placementSourceIds,
              }
            );
          }

          syncRuntime((value) => ({ ...value, batchId }));
          const batch = batchId ? await uploads.waitForBatch(batchId) : [];
          if (batch.some((item) => item.status === 'suspended')) {
            syncRuntime((value) => ({
              ...value,
              status: 'waiting',
              error: 'deviceMedia.sync.errors.targetUnavailable',
            }));
            return false;
          }
          const verifiedBatch =
            mapping && targetAlbum
              ? batch.map((item) =>
                  verifyDeviceMediaSyncPlacement(item, targetAlbum.photoIds, item.automatic?.requestPlacement === false)
                )
              : batch;
          const result = summarizeDeviceMediaSyncBatch(verifiedBatch, completeScope);
          const placementSourceIds = batch
            .filter((item) => item.placement === 'placed')
            .map((item) => item.sourceIdentity);
          summary = {
            uploaded: summary.uploaded + result.summary.uploaded,
            deduplicated: summary.deduplicated + result.summary.deduplicated,
            collisionsKept: summary.collisionsKept + result.summary.collisionsKept,
            collisionsSkipped: summary.collisionsSkipped + result.summary.collisionsSkipped,
            failed: summary.failed + result.summary.failed,
            attention: summary.attention + result.summary.attention,
            excluded: summary.excluded + result.summary.excluded,
            canceled: summary.canceled + result.summary.canceled,
          };
          if (mapping) {
            syncProfile((value) => ({
              ...value,
              mappings: value.mappings.map((candidate) =>
                candidate.id === mapping.id
                  ? {
                      ...candidate,
                      status: result.health,
                      lastError: result.error,
                      lastVerifiedAt: completeScope ? Date.now() : candidate.lastVerifiedAt,
                      placementSourceIds: [...new Set([...candidate.placementSourceIds, ...placementSourceIds])],
                    }
                  : candidate
              ),
            }));
          }
          syncRuntime((value) => ({
            ...value,
            summary,
            mappingIndex: index + 1,
            batchId: null,
            error: result.error,
          }));
        } catch (error) {
          const message = error instanceof Error ? error.message : 'deviceMedia.sync.errors.failed';
          if (mapping) {
            syncProfile((value) => ({
              ...value,
              mappings: value.mappings.map((candidate) =>
                candidate.id === mapping.id ? { ...candidate, status: 'attention', lastError: message } : candidate
              ),
            }));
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
  }, []);

  useEffect(() => {
    if (!restored || Platform.OS === 'web' || Platform.isTV) return;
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
    if (!writeStore(PROFILE_FILENAME, profile, (value) => serializeSyncProfile(value as DeviceMediaSyncProfile))) {
      syncRuntime((value) => ({ ...value, error: 'deviceMedia.sync.errors.persist' }));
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
      if (state === 'active' && (profileRef.current.pendingRequested || Boolean(profileRef.current.activeRunId))) {
        void runRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [profile.enabled, restored, syncProfile]);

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
