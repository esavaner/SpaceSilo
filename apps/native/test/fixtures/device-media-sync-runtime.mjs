import { cacheVerified, db, galleryFixture, getAllAsync, readInfo, target } from './device-media-ledger.mjs';
import { expect, onTestFinished, vi } from 'vitest';
import { act, createElement } from 'react';
import { fullPermission, response, scopedRunner, uploadSession } from './device-media-sync.mjs';
import { stubNativeModule } from './native-module.mjs';
import { advance, createTestRoot } from './react-root.mjs';
import * as library from '@/lib/device-media-library';
import * as request from '@/lib/device-media-request';
import { writeDeviceMediaUploadQueue } from '@/lib/device-media-store';
import { openSyncProgress } from '@/lib/device-media-sync-progress';
import * as runner from '@/lib/device-media-sync-runner';
import { createDefaultSyncProfile } from '@/utils/device-media-sync-state';

export const firstUse = { status: 'undetermined', granted: false, accessPrivileges: 'none', canAskAgain: true };

export const runtimeKey = 'device-media-sync-runtime-v1.json';

export async function interruptedRun() {
  const [item, completed] = galleryFixture(2);
  readInfo.mockReturnValue(42);
  const { page } = scopedRunner([completed, item]);
  const files = new Map();
  const key = 'device-media-sync-profile-v1.json';
  const profile = () => JSON.parse(files.get(key));
  const setup = {
    ...createDefaultSyncProfile({ ...target, personalShelfId: 'shelf' }),
    enabled: true,
    pendingRequested: true,
  };
  // Only durable data survives. The last foreground response already committed
  // one photo. Its SQLite outcome is newer than the last runtime snapshot.
  const prior = { ...setup, activeRunId: 'foreground', pendingRequested: false, lastRunAt: Date.now() - 60000 };
  files.set(key, JSON.stringify(prior));
  files.set(
    runtimeKey,
    JSON.stringify({
      status: 'running',
      runId: prior.activeRunId,
      startedAt: prior.lastRunAt,
    })
  );
  const progress = await openSyncProgress(prior, target.installationId, prior.activeRunId);
  await progress.record([
    { item: completed, status: 'uploaded', result: 'uploaded', collisionAction: 'rename' },
    { item, status: 'queued' },
  ]);
  await cacheVerified([{ item: completed, mediaId: 'existing', receiptId: 'existing-receipt' }]);
  let task;
  let wifi;
  let connected = true;
  let charging;
  let pluggedIn = true;
  const networkState = () => ({ isConnected: connected, type: connected ? 'wifi' : 'none' });
  const media = {
    getPermissionsAsync: vi.fn().mockResolvedValue(firstUse),
    requestPermissionsAsync: vi.fn().mockResolvedValue({ ...fullPermission, status: 'granted' }),
  };
  const notifications = vi.fn().mockResolvedValue(true);
  const notificationStatus = vi.fn().mockResolvedValue({ status: 'granted' });
  const modules = {
    'expo-media-library/legacy': media,
    'expo-task-manager': {
      defineTask: (_name, run) => {
        task = run;
      },
    },
    'expo-background-task': {
      BackgroundTaskResult: { Success: true, Failed: false },
      BackgroundTaskStatus: { Available: 1 },
      getStatusAsync: async () => 0,
      unregisterTaskAsync: async () => {},
    },
    'expo-network': {
      NetworkStateType: { WIFI: 'wifi' },
      addNetworkStateListener: (listener) => {
        wifi = listener;
        return { remove: vi.fn() };
      },
      getNetworkStateAsync: async () => networkState(),
    },
    'expo-battery': {
      BatteryState: { CHARGING: 1, FULL: 2 },
      addBatteryStateListener: (listener) => {
        charging = listener;
        return { remove: vi.fn() };
      },
      getBatteryStateAsync: async () => Number(pluggedIn),
    },
  };
  for (const [name, exports] of Object.entries(modules)) stubNativeModule(name, exports);
  const reconnect = vi.fn(async () => true);
  const album = {
    syncMembership: vi.fn(async () => ({ available: true, photoIds: [] })),
    addPhotos: vi.fn(),
  };
  let offset = 0;
  const gallery = {
    checkDeviceMedia: vi.fn(async ({ assets }) => response(assets, 'local-only')),
    startDeviceMediaUpload: vi.fn(async () => uploadSession(offset)),
    uploadDeviceMediaChunk: vi.fn(async () => {
      offset = 3;
      wifi({ isConnected: false });
      throw new TypeError('offline');
    }),
    finalizeDeviceMediaUpload: vi.fn(async () => ({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' })),
  };
  const connections = { servers: [], allServers: [], isLoading: true };
  vi.doMock('expo-router', () => ({ useRouter: () => ({}), useIsFocused: () => true }));
  vi.doMock('@/api/core.client', () => ({
    CoreApiClient: class {
      account = { id: target.accountId };
      reconnect = reconnect;
      gallery = gallery;
      album = album;
    },
  }));
  const t = (key, options) => (options?.count === undefined ? key : key + '=' + options.count);
  const queryClient = { invalidateQueries: vi.fn() };
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t, i18n: { language: 'en' } }) }));
  vi.doMock('@tanstack/react-query', () => ({ useQueryClient: () => queryClient }));
  vi.doMock('@repo/shared/native/toast', () => ({
    toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
  }));
  vi.doMock('@/i18n/translate', () => ({}));
  vi.doMock('@/lib/device-media-sync-runner', () => runner);
  vi.doMock('@/lib/device-media-request', () => request);
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));
  vi.doMock('@/lib/device-media-sync-notifications', () => ({
    requestSyncNotificationPermission: notifications,
    readSyncNotificationPermission: notificationStatus,
    listenForSyncNotification: vi.fn(),
    beginSyncExecution: async () => false,
    endSyncExecution: (execution) => execution.release(),
    clearDeviceMediaSyncProgressNotification: vi.fn(),
    updateDeviceMediaSyncProgressNotification: vi.fn(),
  }));
  const writeDocument = vi.fn((file, value) => !!files.set(file, value));
  vi.doMock('@/lib/document-store', () => ({
    readAppDocumentTextSync: (file) => files.get(file),
    writeAppDocumentText: writeDocument,
  }));
  vi.doMock('@/utils/storage', () => ({
    storage: {
      get: async () =>
        JSON.stringify([{ id: 'server', type: 'core', label: 'Home', hidden: false, baseUrl: 'https://test.invalid' }]),
    },
  }));
  let sequence = 0;
  vi.doMock('@/utils/common', async (original) => ({ ...(await original()), createId: () => 'run-' + sequence++ }));
  vi.doMock('@/utils/device-media-identity', () => ({ getDeviceMediaInstallationId: async () => 'installation' }));
  vi.doMock('@expo/metro-runtime', () => ({}));
  vi.doMock('expo-router/entry', () => ({}));
  await import('../../index.js');
  // A cold Android worker loads the app entry without importing a single route.
  expect(task).toBeTypeOf('function');
  const sync = await import('@/providers/DeviceMediaSyncProvider');
  onTestFinished(() => vi.resetModules());
  return {
    item,
    completed,
    page,
    files,
    writeDocument,
    key,
    profile,
    setup,
    prior,
    task,
    media,
    notifications,
    notificationStatus,
    reconnect,
    queryClient,
    gallery,
    album,
    sync,
    connections,
    setWifi(value, notify = true) {
      connected = value;
      if (notify) wifi(networkState());
    },
    setCharging(value) {
      pluggedIn = value;
      charging({ batteryState: Number(value) });
    },
  };
}

// Keep the real Sync route subscribed through the outage. Only replace host
// views and unrelated settings, so a navigation or remount cannot wake it.
async function syncRoute(view) {
  const Container = ({ children }) => children;
  const Text = ({ children }) => {
    const text = [children].flat().join('');
    if (text.startsWith('sync.progress.uploaded')) view.progress = text;
    if (text.startsWith('sync.activity.')) view.activity = text;
    if (['sync.completed', 'sync.issues', 'sync.canceled'].includes(text)) view.result = text;
    if (text === 'sync.queue.empty') view.emptyQueue = true;
    if (text === 'sync.notificationsOff') view.notificationsOff = true;
    return null;
  };
  vi.doMock('styled-components/native');
  vi.doMock('@repo/shared/native', async () => ({
    Badge: ({ children }) => {
      if (String(children).startsWith('sync.status.')) view.status = children;
      return null;
    },
    Button: () => null,
    IconButton: ({ accessibilityLabel, disabled }) => {
      if (accessibilityLabel === 'sync.editSettings') view.editDisabled = disabled;
      return null;
    },
    ErrorMessage: Text,
    EmptyState: ({ description }) => Text({ children: description }),
    Modal: ({ pinnedHeader, children }) => createElement(Container, null, pinnedHeader, children),
    usePagination: (items) => ({ currentItems: items, totalCount: items.length, itemsPerPage: 20 }),
    ModalButtons: Container,
    Switch: () => null,
    Text: { H3: Text, H2: Text, H1: Text, L: Text, M: Text, S: Text, Caption: Text },
    ...(await import('./theme.mjs')),
    useModal: () => ({}),
  }));
  vi.doMock('@/components/base-layout', () => ({ BaseLayout: Container }));
  for (const modal of ['Album', 'Settings'])
    vi.doMock('@/components/modals/DeviceMediaSync' + modal + '.modal', () => ({}));
  vi.doMock('@/hooks/useShelfList', () => ({ useShelfList: () => ({ shelves: [] }) }));
  const queue = await import('@/components/modals/DeviceMediaSyncQueue.modal');
  const Route = (await import('@/app/(tabs)/sync.tsx')).default;
  return () => createElement(view.showQueue ? queue.DeviceMediaSyncQueueModal : Route);
}

export async function mountInterruptedRun({ fresh = false, chargingOnly = false, enabled = true } = {}) {
  const fixture = await interruptedRun();
  const { item, prior, gallery, sync, connections, reconnect } = fixture;
  if (fresh) {
    fixture.files.set(
      fixture.key,
      JSON.stringify({ ...fixture.setup, chargingOnly, enabled, pendingRequested: enabled })
    );
    fixture.files.delete(runtimeKey);
  }
  const { AppState } = await import('react-native');
  const { DeviceMediaUploadProvider, useDeviceMediaUpload } = await import('@/providers/DeviceMediaUploadProvider');
  AppState.currentState = 'active';
  if (!fresh)
    await writeDeviceMediaUploadQueue(
      [
        {
          id: 'saved',
          batchId: 'old',
          clientUploadId: 'saved-upload',
          serverId: target.serverId,
          accountId: target.accountId,
          deviceItem: item,
          sourceIdentity: library.getDeviceMediaItemSourceIdentity(item),
          status: 'uploading',
          sessionId: 'session',
          automatic: {
            runId: prior.activeRunId,
            mappingId: 'library',
            profileRevision: prior.revision,
            collisionPolicy: 'rename',
          },
        },
      ],
      []
    );
  const queue = Promise.withResolvers();
  getAllAsync.mockImplementationOnce(async (sql) => {
    await queue.promise;
    return db.prepare(sql).all();
  });
  gallery.uploadDeviceMediaChunk.mockResolvedValue({ bytesReceived: 3 });
  const server = { id: target.serverId, client: { status: 'initializing', gallery, reconnect } };
  const root = createTestRoot(() => {
    AppState.currentState = 'background';
  });
  const view = {};
  const Route = fresh && (await syncRoute(view));
  function Read() {
    view.state = sync.useDeviceMediaSync();
    view.uploads = useDeviceMediaUpload();
    return Route ? createElement(Route) : null;
  }
  const render = async () => {
    await root.renderAsync(
      createElement(
        DeviceMediaUploadProvider,
        null,
        createElement(sync.DeviceMediaSyncProvider, null, createElement(Read))
      )
    );
    await advance(10);
  };
  await render();
  expect(view.uploads.restored).toBe(false);
  connections.allServers = [server];
  await act(async () => queue.resolve());
  await render();
  if (!fresh) expect(view.uploads.items[0].status).toBe('suspended');
  expect(fixture.page).not.toHaveBeenCalled();
  connections.isLoading = false;
  function connect(accountId = target.accountId) {
    server.client.status = 'logged_in';
    server.client.account = { id: accountId };
    connections.servers = [server];
  }
  if (fresh) connect();
  gallery.cancelDeviceMediaUpload = vi.fn(async () => {});
  const reopen = async () => {
    await root.renderAsync(null);
    view.status = view.progress = view.activity = view.emptyQueue = view.result = undefined;
    await render();
  };
  return { ...fixture, view, server, render, reopen, connect };
}
