import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { stubNativeModule } from './native-module.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { photo } from './device-media';
import { phoneCompanions } from '../../shared/test/phone-companions';
import { buildDeviceMediaUploadRequest } from '../src/lib/device-media-upload';
import { act, createElement } from 'react';
import { advance, createHookRenderer, createTestRoot } from './react-root.mjs';
import { afterAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { startDeviceMediaBaseline } from '../src/lib/device-media-baseline';
import { openSyncProgress } from '../src/lib/device-media-sync-progress';
import { syncCreationKey, syncUploadId } from '../src/lib/device-media-sync-policy';
import {
  createGalleryVerification,
  findGalleryReservations,
  restoreGalleryPairs,
} from '../src/lib/device-media-gallery';
import { getDeviceMediaGalleryBadgeStatus } from '../src/utils/device-media-status';
import { mergeGalleryFeedSources, mergeGalleryPairs } from '../src/utils/gallery-feed-merge';
import { galleryChecks, galleryDemand, galleryTimeline } from '../src/utils/gallery-timeline';
import * as refresh from '../src/lib/device-media-refresh';
import { verifyDeviceMedia } from '../src/lib/device-media-verification';
import * as library from '../src/lib/device-media-library';
import * as request from '../src/lib/device-media-request';
import * as runner from '../src/lib/device-media-sync-runner';
import { createDefaultSyncProfile, createSyncMapping } from '../src/utils/device-media-sync-state';
import { writeDeviceMediaChunk } from '../src/lib/device-media-upload';
import {
  readDeviceMediaHashes,
  invalidateDeviceMediaMatches,
  reconcileServerMedia,
  readDeviceMediaStatuses,
  readDeviceMediaUploadQueue,
  writeDeviceMediaUploadQueue,
  writeDeviceMediaPlacements,
} from '../src/lib/device-media-store';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  acknowledgedPlacement,
  getDeviceMediaStatusVersion,
  placementKey,
  loadRoutineDeviceMediaStatusCache,
  reconcileUnconfirmedUploads,
  saveDeviceMediaStatusCache,
} from '../src/utils/device-media-status-cache';
import { getDeviceMediaInstallationId } from '../src/utils/device-media-identity';

const { platform, bytesByUri, readBytes, readInfo, openDatabase, storage } = vi.hoisted(() => ({
  platform: { OS: 'android', isTV: false },
  bytesByUri: new Map(),
  readBytes: vi.fn(),
  readInfo: vi.fn(),
  openDatabase: vi.fn(),
  storage: { get: vi.fn(), set: vi.fn() },
}));
vi.mock('react-native', () => ({
  Platform: platform,
  AppState: { currentState: 'background', addEventListener: () => ({ remove: vi.fn() }) },
}));
vi.mock('../src/lib/device-media-sqlite', () => ({ openDeviceMediaDatabase: openDatabase }));
vi.mock('../src/utils/storage', () => ({ storage }));
vi.mock('expo-file-system', () => ({
  Directory: class {
    create() {}
  },
  Paths: {},
  FileMode: {},
  File: class {
    constructor(uri) {
      this.bytes = bytesByUri.get(uri);
    }
    open() {
      const { bytes } = this;
      return {
        offset: 0,
        readBytesSync(length) {
          return bytes.slice(this.offset, this.offset + length);
        },
        close() {},
      };
    }
    writeSync(bytes) {
      this.bytes = bytes;
    }
    delete() {
      this.bytes = undefined;
    }
    get exists() {
      return Boolean(this.bytes);
    }
    info() {
      return { exists: this.exists, size: this.bytes?.length, modificationTime: readInfo() };
    }
  },
}));

const { hashDeviceMediaItem } = library;
const { runDeviceMediaSync, runDeviceMediaUploadBatch, transferDeviceMediaItem } = runner;
const require = createRequire(import.meta.url);
const nativeHash = vi.fn();
const cancel = vi.fn();
const contentSize = vi.fn();
const cameraRollMembers = vi.fn();
let stopExecution;
const directory = mkdtempSync(join(tmpdir(), 'spacesilo-ledger-'));
const path = join(directory, 'ledger.db');
const db = new DatabaseSync(path);
const runAsync = vi.fn(async (sql, ...params) => db.prepare(sql).run(...params));
const getAllAsync = vi.fn(async (sql, ...params) => db.prepare(sql).all(...params));
const readsOf = (table) => getAllAsync.mock.calls.filter(([sql]) => sql.includes('FROM ' + table));
openDatabase.mockResolvedValue({
  execAsync: async (sql) => db.exec(sql),
  getAllAsync,
  runAsync,
  closeAsync: async () => db.close(),
});
afterAll(() => {
  db.close();
  unlinkSync(path);
  rmdirSync(directory);
});

beforeEach(async () => {
  onTestFinished(() => vi.unstubAllEnvs());
  onTestFinished(
    stubNativeModule('expo', {
      requireOptionalNativeModule: () => ({
        cameraRollMembers,
        async claim(token) {
          stopExecution = (cancel) => this.stop({ token, cancel, at: Date.now() });
          return true;
        },
        release: async () => {},
        addListener(_event, stop) {
          this.stop = stop;
          return { remove: vi.fn() };
        },
      }),
      requireNativeModule(name) {
        if (name !== 'SpaceSiloMediaHash') throw new Error('Unexpected native module');
        return { hash: nativeHash, cancel, contentSize };
      },
    })
  );
  nativeHash.mockReset().mockImplementation(async (_id, uri, size) => {
    const bytes = bytesByUri.get(uri);
    if (bytes?.length !== size) return null;
    readBytes(size);
    return createHash('sha256').update(bytes).digest('hex');
  });
  cancel.mockReset().mockResolvedValue(undefined);
  contentSize.mockReset().mockImplementation(async (uri) => bytesByUri.get(uri)?.length ?? null);
  cameraRollMembers.mockReset().mockResolvedValue([]);
  platform.OS = 'android';
  platform.isTV = false;
  readBytes.mockClear();
  readInfo.mockReset();
  bytesByUri.clear();
  await readDeviceMediaUploadQueue();
  db.exec(
    'DELETE FROM hashes; DELETE FROM statuses; DELETE FROM upload_queue; DELETE FROM sync_outcomes; DELETE FROM sync_discovery;'
  );
  getAllAsync.mockClear();
  runAsync.mockClear();
});

const target = { serverId: 'server', accountId: 'account', installationId: 'installation' };
async function cacheVerifiedDeviceMediaItems(records) {
  const groups = Object.groupBy(records, ({ serverId, accountId }) => JSON.stringify([serverId, accountId]));
  for (const group of Object.values(groups)) {
    const { serverId, accountId } = group[0];
    await saveDeviceMediaStatusCache(
      serverId,
      accountId,
      group.map((record) => ({ ...record, status: 'on-server' }))
    );
  }
}

const loadStatus = (item, server = target.serverId, account = target.accountId) =>
  loadRoutineDeviceMediaStatusCache(server, account, [item]);

it('restores per-version counts across handoff and retries without using them as verification evidence', async () => {
  const profile = createDefaultSyncProfile(target);
  const open = () => openSyncProgress(profile, target.installationId, 'run');
  const items = Array.from({ length: 7 }, (_, id) => photo({ id: String(id) }));
  const tracker = await open();
  await tracker.record(items.map((item) => ({ item, status: 'queued' })));
  await tracker.record([
    { item: items[0], status: 'uploaded', result: 'uploaded', collisionAction: 'rename' },
    { item: items[1], status: 'failed' },
    { item: items[2], status: 'skipped', result: 'excluded' },
    { item: items[3], status: 'canceled' },
    { item: items[4], status: 'uncertain' },
    { item: items[5], status: 'uploaded', result: 'deduplicated' },
    { item: items[6], status: 'suspended' },
  ]);
  const restored = await open();
  expect(restored.summary).toEqual(tracker.summary);
  expect(restored.summary).toMatchObject({
    uploaded: 1,
    collisionsKept: 1,
    failed: 1,
    excluded: 1,
    canceled: 1,
    uncertain: 1,
    deduplicated: 1,
    pending: 1,
  });
  await restored.record([
    { item: items[0], status: 'uploaded', result: 'deduplicated' },
    { item: items[0], status: 'uploaded', result: 'uploaded' },
    { item: items[1], status: 'uploaded', result: 'uploaded' },
    { item: items[6], status: 'uploaded', result: 'uploaded' },
    { item: photo({ id: '0', modificationTime: 43 }), status: 'uploaded', result: 'deduplicated' },
  ]);
  await restored.scope('album', true, [{ item: items[0], placement: 'not-in-target-album' }]);
  expect((await open()).summary).toMatchObject({
    uploaded: 3,
    collisionsKept: 1,
    deduplicated: 2,
    pending: 0,
    failed: 0,
    missingPlacements: 1,
  });
  expect((await readDeviceMediaStatuses('server', 'account', ['0'])).size).toBe(0);
  const other = await openSyncProgress({ ...profile, accountId: 'other' }, target.installationId, 'run');
  expect(other.summary.uploaded).toBe(0);
});
const response = (assets, status = 'on-server') => ({
  results: assets.map(({ assetId, sourceId, components }) => ({
    assetId,
    sourceId,
    status,
    mediaId: status === 'on-server' ? 'media' : undefined,
    requiredComponents: components.length,
    verifiedComponents: status === 'on-server' ? components.length : 0,
  })),
});

function gallerySession({
  online = true,
  check = vi.fn(async ({ assets }) => response(assets)),
  accountId = 'account',
} = {}) {
  const updates = {};
  const failed = vi.fn();
  const session = createGalleryVerification(
    { ...target, accountId, check },
    online,
    (changes) => Object.assign(updates, changes),
    failed
  );
  onTestFinished(() => session.update([]));
  const badge = (item) => getDeviceMediaGalleryBadgeStatus(updates[item.id]?.status);
  return { ...session, updates, check, failed, badge };
}

function galleryFixture(count) {
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  return localPhotos(count);
}

function localPhotos(count) {
  return Array.from({ length: count }, (_, index) => {
    const item = photo({ id: String(index) });
    bytesByUri.set(item.uri, new Uint8Array([0, 0, index]));
    return item;
  });
}

it('publishes small ready batches ahead of a delayed file, drops a fling and reopens warm without reads or requests', async () => {
  const items = galleryFixture(32);
  const slow = items[0];
  slow.components[0].type = 'video';
  const deferred = Promise.withResolvers();
  const digest = nativeHash.getMockImplementation();
  nativeHash.mockImplementation((id, uri, ...args) => (uri === slow.uri ? deferred.promise : digest(id, uri, ...args)));
  const session = gallerySession();
  session.update(items.slice(12));
  await vi.advanceTimersByTimeAsync(10);
  session.update(items.slice(0, 10));
  await vi.advanceTimersByTimeAsync(80);
  expect(session.updates[slow.id].status).toBe('checking');
  expect(session.badge(slow)).toBeUndefined();
  expect(session.badge(items[1])).toBe('on-server');
  expect(session.check.mock.calls.map(([{ assets }]) => assets.length)).toEqual([4, 4, 1]);
  expect(nativeHash.mock.calls.map(([, uri]) => uri)).toEqual([...items.slice(1, 10), slow].map((item) => item.uri));
  session.update([]);
  deferred.resolve('b'.repeat(64));
  await vi.advanceTimersByTimeAsync(10);
  expect(session.check).toHaveBeenCalledTimes(3);
  expect(
    (
      await readDeviceMediaStatuses(
        'server',
        'account',
        items.map((i) => i.platformAssetId)
      )
    ).size
  ).toBe(9);
  readInfo.mockClear();
  nativeHash.mockClear();
  const warm = gallerySession();
  warm.update(items.slice(1, 10));
  await vi.advanceTimersByTimeAsync(1);
  expect(warm.badge(items[1])).toBe('on-server');
  await vi.advanceTimersByTimeAsync(99);
  expect(warm.updates[items[1].id]).toMatchObject({ status: 'on-server', mediaId: 'media' });
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(warm.check).not.toHaveBeenCalled();
});

it('restores only fresh complete SQLite pairs for this installation, source and signed-in target', async () => {
  const [main, raw, other] = galleryFixture(3);
  const full = { ...main, components: [...main.components, { ...raw.components[0], role: 'raw' }] };
  const light = { ...full, components: full.components.map((part) => ({ ...part, size: null })) };
  await cacheVerifiedDeviceMediaItems([{ ...target, item: full, mediaId: 'remote' }]);
  const restore = (item = light, context = {}, active = () => true) =>
    restoreGalleryPairs({ ...target, ...context }, [item], active);
  expect(await restore()).toMatchObject({ [main.id]: { status: 'on-server', mediaId: 'remote' } });
  expect(readInfo).toHaveBeenCalledTimes(2);
  readInfo.mockClear();
  for (const key of ['installationId', 'serverId', 'accountId'])
    expect(await restore(light, { [key]: 'other' })).toEqual({});
  expect(await restore({ ...light, sourceAlbums: [{ id: 'moved' }] })).toEqual({});
  expect(await restore({ ...light, availability: 'unavailable' })).toEqual({});
  expect(await restore(light, {}, () => false)).toEqual({});
  expect(await restore({ ...other, filename: main.filename })).toEqual({});
  expect(await restore(main)).toEqual({});
  expect(readInfo).not.toHaveBeenCalled();
  bytesByUri.set(raw.uri, Uint8Array.of(0, 1, 2, 3));
  expect(await restore()).toEqual({});
  bytesByUri.delete(raw.uri);
  expect(await restore()).toEqual({});
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  expect(await restore(full)).toEqual({});
  for (const status of ['in-server-trash', 'deleted-on-server', 'partially-backed-up', 'on-server']) {
    await saveDeviceMediaStatusCache('server', 'account', [
      { ...target, item: full, status, mediaId: status === 'on-server' ? null : 'remote' },
    ]);
    expect(await restore(full)).toEqual({});
  }
  expect(nativeHash).not.toHaveBeenCalled();
});

it('shares a pending size lookup between page restoration and a visible check', async () => {
  const [item] = galleryFixture(1);
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'remote' }]);
  const light = { ...item, components: [{ ...item.components[0], uri: 'content://1', size: null }] };
  const slow = Promise.withResolvers();
  contentSize.mockReturnValueOnce(slow.promise);
  const pending = restoreGalleryPairs(target, [light], () => true);
  const session = gallerySession();
  session.update([light]);
  await vi.advanceTimersByTimeAsync(100);
  slow.resolve(3);
  expect((await pending)[item.id].mediaId).toBe('remote');
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].mediaId).toBe('remote');
  expect(contentSize).toHaveBeenCalledOnce();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(session.check).not.toHaveBeenCalled();
});

it('overlaps a bounded number of pair reads and drops invalidated or interrupted work', async () => {
  const items = galleryFixture(12).map((item) => ({
    ...item,
    components: [{ ...item.components[0], uri: 'content://' + item.platformAssetId }],
  }));
  await cacheVerifiedDeviceMediaItems(items.map((item) => ({ ...target, item, mediaId: item.id })));
  const light = items.map((item) => ({ ...item, components: [{ ...item.components[0], size: null }] }));
  const slow = Promise.withResolvers();
  const rest = Promise.withResolvers();
  contentSize.mockImplementationOnce(() => slow.promise).mockImplementation(() => rest.promise);
  const active = new Set(light);
  const pending = restoreGalleryPairs(target, light, (item) => active.has(item));
  await vi.advanceTimersByTimeAsync(1);
  expect(contentSize).toHaveBeenCalledTimes(4);
  active.delete(light[0]);
  slow.resolve(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(contentSize).toHaveBeenCalledTimes(5);
  active.clear();
  rest.resolve(3);
  expect(await pending).toEqual({});
  expect(contentSize).toHaveBeenCalledTimes(5);
  expect(readsOf('statuses')).toHaveLength(1);
  expect(nativeHash).not.toHaveBeenCalled();
});

it('publishes the known pair in a page without waiting for a different file to resolve', async () => {
  const [first, other] = galleryFixture(2);
  const slow = { ...first, components: [{ ...first.components[0], uri: 'content://first' }] };
  await cacheVerifiedDeviceMediaItems([slow, other].map((item) => ({ ...target, item, mediaId: item.id })));
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const ready = vi.fn();
  const result = restoreGalleryPairs(
    target,
    [{ ...slow, components: [{ ...slow.components[0], size: null }] }, other],
    () => true,
    ready
  );
  await vi.advanceTimersByTimeAsync(800);
  expect(ready).toHaveBeenCalledExactlyOnceWith({ [other.id]: expect.objectContaining({ mediaId: other.id }) });
  delayed.resolve(3);
  expect(Object.keys(await result).sort()).toEqual([first.id, other.id]);
});

async function mountDeviceGallery(page, cameraRollTimeline = library.cameraRollTimeline) {
  let onChange;
  const { AppState } = await import('react-native');
  AppState.currentState = 'active';
  const restoreNetwork = stubNativeModule('expo-network', {
    addNetworkStateListener: () => ({ remove: vi.fn() }),
    getNetworkStateAsync: async () => ({ isConnected: true }),
  });
  vi.doMock('expo-constants', () => ({ default: {} }));
  vi.doMock('@/api/_client', () => ({ ClientStatus: { LOGGED_IN: 'logged_in' } }));
  vi.doMock('@/utils/device-media-identity', () => ({
    getDeviceMediaInstallationId: async () => target.installationId,
  }));
  vi.doMock('@/lib/device-media-library', () => ({
    ...library,
    cameraRollTimeline,
    listDeviceMediaPage: page,
    subscribeDeviceMediaLibrary: (listener) => {
      onChange = listener;
      return () => {};
    },
  }));
  vi.doMock('@/lib/device-media-refresh', () => refresh);
  const root = createTestRoot(() => {
    AppState.currentState = 'background';
    restoreNetwork();
    vi.doUnmock('@/api/_client');
    vi.doUnmock('@/lib/device-media-library');
    vi.doUnmock('@/utils/device-media-identity');
    vi.doUnmock('@/lib/device-media-refresh');
    vi.resetModules();
  });
  const { useDeviceMediaGallery, useGalleryPairReservations } = await import('../src/hooks/useDeviceMediaGallery');
  const check = vi.fn(async ({ assets }) => response(assets));
  const server = {
    id: target.serverId,
    client: { account: { id: target.accountId }, status: 'logged_in', gallery: { checkDeviceMedia: check } },
  };
  return {
    renderHook: (useHook) => createHookRenderer((child) => act(async () => root.render(child)), useHook),
    useDeviceMediaGallery,
    useGalleryPairReservations,
    server,
    check,
    changed: (ids) => onChange({ updatedAssetIds: ids }),
  };
}

it('keeps the deep Camera Roll extent during re-enumeration and clears it when access is revoked', async () => {
  const [first, last] = galleryFixture(2);
  const positions = [first, last].map(({ id, platformAssetId }, i) => ({ id, assetId: platformAssetId, time: 2 - i }));
  const refresh = Promise.withResolvers();
  const timeline = vi.fn().mockResolvedValueOnce(positions).mockReturnValueOnce(refresh.promise);
  const page = vi.fn(async ({ cameraRollIds }) => ({
    permission: { granted: true, accessPrivileges: 'all' },
    items: cameraRollIds ? [last] : [first],
    companions: { access: 'all', groups: new Map() },
    nextCursor: cameraRollIds ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, changed } = await mountDeviceGallery(page, timeline);
  const wanted = [last.platformAssetId];
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, wanted });
  });
  await render();
  expect(state.items).toEqual([first, last]);
  await act(async () => changed([]));
  expect(state.timeline).toEqual(positions);
  expect(state.items).toEqual([first, last]);
  page.mockResolvedValueOnce({ permission: { granted: false }, items: [], nextCursor: null });
  await act(async () => changed([]));
  await act(async () => refresh.resolve(positions));
  expect(state.timeline).toBeUndefined();
  expect(state.items).toEqual([]);
});

it('keeps the viewed Camera Roll photo mounted on return from sharing until the library removes it', async () => {
  const [first, viewed] = galleryFixture(2);
  const positions = [first, viewed].map(({ id, platformAssetId }) => ({ id, assetId: platformAssetId, time: 1 }));
  const refresh = Promise.withResolvers();
  const head = {
    permission: { granted: true, accessPrivileges: 'all' },
    items: [first],
    companions: { access: 'all', groups: new Map() },
    nextCursor: 'more',
  };
  const deep = { permission: head.permission, items: [viewed], nextCursor: null };
  const page = vi.fn(async ({ cameraRollIds }) => (cameraRollIds ? deep : head));
  const { renderHook, useDeviceMediaGallery } = await mountDeviceGallery(page, async () => positions);
  const { AppState } = await import('react-native');
  const listener = vi.spyOn(AppState, 'addEventListener');
  onTestFinished(() => listener.mockRestore());
  const wanted = [viewed.platformAssetId];
  const visible = [];
  const render = renderHook(({ viewerId }) => {
    const state = useDeviceMediaGallery({ enabled: true, wanted, viewerId });
    if (viewerId) visible.push(state.items.some(({ id }) => id === viewerId));
  });
  await render();
  await render({ viewerId: viewed.id });
  const change = listener.mock.calls.find(([event]) => event === 'change')[1];
  await act(async () => change('background'));
  page.mockResolvedValueOnce(head).mockReturnValueOnce(refresh.promise);
  await act(async () => change('active'));
  expect(page.mock.lastCall[0].cameraRollIds).toEqual([viewed.platformAssetId]);
  expect(visible.at(-1)).toBe(true);
  await act(async () => refresh.resolve(deep));
  expect(visible).not.toContain(false);
  await act(async () => change('background'));
  page.mockResolvedValueOnce({ ...head, companions: undefined, nextCursor: null });
  await act(async () => change('active'));
  expect(visible.at(-1)).toBe(false);
});

it('keeps already paged phone items open while reconnect restores a pair with a slow size read', async () => {
  const [first, second] = galleryFixture(2);
  const full = { ...second, components: [{ ...second.components[0], uri: 'content://second' }] };
  await cacheVerifiedDeviceMediaItems([{ ...target, item: full, mediaId: 'remote' }]);
  const light = { ...full, components: [{ ...full.components[0], size: null }] };
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const page = vi.fn(async ({ cursor }) => ({
    permission: { granted: true },
    items: [cursor ? light : first],
    nextCursor: cursor ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(page);
  let state;
  const render = renderHook(({ connected }) => {
    state = useDeviceMediaGallery({ enabled: true, server: connected ? server : undefined });
  });
  await render();
  await act(async () => state.loadMore());
  await render({ connected: true });
  expect(contentSize).toHaveBeenCalledOnce();
  expect(state.items).toEqual([first, light]);
  expect(state.mediaIds[second.id]).toBeUndefined();
  await act(async () => delayed.resolve(3));
  expect(state.mediaIds[second.id]).toBe('remote');
  expect(page).toHaveBeenCalledTimes(2);
  expect(check).not.toHaveBeenCalled();
});

it('drops the old Gallery match and digest when only the separately listed companion is edited', async () => {
  const [main, raw] = galleryFixture(2);
  const item = { ...main, components: [main.components[0], { ...raw.components[0], role: 'raw', filename: '0.dng' }] };
  await hashDeviceMediaItem(item);
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'old' }]);
  const page = async () => ({ permission: { granted: true }, items: [{ ...item }], nextCursor: null });
  const { renderHook, useDeviceMediaGallery, server, check, changed } = await mountDeviceGallery(page);
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
  });
  await render();
  expect(state.mediaIds[item.id]).toBe('old');
  await act(async () => state.onVisibleDeviceIds([item.id]));
  const edited = Uint8Array.of(3, 2, 1);
  bytesByUri.set(raw.uri, edited);
  await act(async () => changed([raw.platformAssetId]));
  expect(state.mediaIds[item.id]).toBeUndefined();
  await advance(100);
  expect(check.mock.lastCall[0].assets[0].components[1]).toEqual({
    role: 'sidecar:dng',
    sha256: createHash('sha256').update(edited).digest('hex'),
  });
  expect(readBytes).toHaveBeenCalledTimes(3);
});

it('looks up Gallery matches and updates affected assets without scanning every status', async () => {
  const { serverId, accountId } = target;
  const plan = () => {
    const [sql, ...args] = getAllAsync.mock.lastCall;
    return db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(...args)
      .map(({ detail }) => detail);
  };
  await findGalleryReservations(target, ['copy'], new Set());
  expect(plan()).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/SEARCH statuses USING .*statuses_matches .*mediaId=\?/),
      expect.stringMatching(/SEARCH statuses USING .*statuses_moves .*<expr>=\?/),
    ])
  );
  const byAsset = expect.stringContaining(
    'SEARCH statuses USING PRIMARY KEY (serverId=? AND accountId=? AND assetId=?)'
  );
  await reconcileServerMedia(serverId, accountId, Date.now(), { items: [{ type: 'photo', id: 'copy' }] });
  expect(plan()).toContainEqual(byAsset);
  await invalidateDeviceMediaMatches(serverId, accountId, ['copy']);
  expect(plan()).toContainEqual(byAsset);
});

it('leaves deleted, inaccessible, changed and out-of-scope originals visible on the server', async () => {
  const items = galleryFixture(8);
  const ids = items.map((item, index) => 'm' + index);
  await cacheVerifiedDeviceMediaItems(items.map((item, i) => ({ ...target, item, mediaId: ids[i] })));
  const member = (id, fields = {}) => ({
    id,
    uri: 'file:///sdcard/DCIM/Camera/' + id + '.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: 'primary:volume:1:1',
    ...fields,
  });
  cameraRollMembers.mockResolvedValue([
    member('0'),
    member('2', { uri: 'file:///sdcard/Download/2.jpg' }),
    member('3', { modificationTime: 43 }),
    member('4', { size: 4 }),
    member('5', { albumId: 'other' }),
  ]);
  const find = (context = {}) => findGalleryReservations({ ...target, ...context }, ids.slice(0, 7), new Set(['6']));
  for (const key of ['installationId', 'serverId', 'accountId']) expect((await find({ [key]: 'other' })).size).toBe(0);
  expect(cameraRollMembers).not.toHaveBeenCalled();
  expect([...(await find()).keys()]).toEqual(['m0']);
  expect(cameraRollMembers.mock.calls[0][0].sort()).toEqual(['0', '1', '2', '3', '4', '5']);
  await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['m0']);
  expect((await find()).size).toBe(0);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  cameraRollMembers.mockClear();
  expect((await find()).size).toBe(0);
  expect(cameraRollMembers).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it.each(['in-server-trash', 'deleted-on-server'])(
  'keeps moved display evidence separate from %s across relaunch and sync',
  async (status) => {
    const [item] = localPhotos(1);
    readInfo.mockReturnValue(42);
    const movedTo = { mediaId: 'moved', groupId: 'family', contentVersion: 'all-files' };
    const { run, checkDeviceMedia } = scopedRunner([item]);
    checkDeviceMedia.mockImplementation(async ({ assets }) => ({
      personalGroupId: 'home',
      results: response(assets, status).results.map((result) => ({
        ...result,
        movedTo,
        ...(status === 'in-server-trash' && { mediaId: 'source', groupId: 'home', contentVersion: 'personal' }),
      })),
    }));
    const uploadBatch = vi.fn();
    for (let pass = 0; pass < 2; pass++) {
      expect((await run({ uploadBatch })).summary).toMatchObject({ excluded: 1, uploaded: 0, deduplicated: 0 });
    }
    expect(checkDeviceMedia).toHaveBeenCalledOnce();
    expect(uploadBatch).not.toHaveBeenCalled();
    const restore = (context = {}, photo = item) => restoreGalleryPairs({ ...target, ...context }, [photo], () => true);
    expect((await restore())[item.id]).toMatchObject({ status, movedTo });
    expect((await restore())[item.id].mediaId).toBeUndefined();
    for (const key of ['installationId', 'serverId', 'accountId'])
      expect(await restore({ [key]: 'other' })).toEqual({});
    expect(await restore({}, { ...item, modificationTime: 1234 })).toEqual({});
    cameraRollMembers.mockResolvedValue([
      {
        id: '0',
        uri: 'file:///sdcard/DCIM/Camera/0.jpg',
        size: 3,
        modificationTime: 42,
        changeVersion: 'primary:volume:1:1',
      },
    ]);
    const reservations = await findGalleryReservations(target, ['moved', 'source'], new Set());
    expect([...reservations.keys()]).toEqual(['moved']);
    expect(reservations.get('moved')).toMatchObject({ movedGroupId: 'family', movedVersion: 'all-files' });
    const remote = { id: 'moved', type: 'photo', groupId: 'family', contentVersion: 'all-files' };
    const reconcile = (evidence) => reconcileServerMedia('server', 'account', Date.now(), evidence);
    expect(await reconcile({ items: [remote] })).toEqual([]);
    expect(await reconcile({ items: [] })).toEqual([]);
    for (const evidence of [
      { items: [{ ...remote, contentVersion: 'edited' }] },
      { items: [remote], trash: true },
      { groups: ['home'] },
    ]) {
      expect(await reconcile(evidence)).toEqual(['0']);
      expect(await restore()).toEqual({});
      await run({ uploadBatch });
    }
    expect(await invalidateDeviceMediaMatches('server', 'account', ['moved'])).toEqual(['0']);
    expect(await restore()).toEqual({});
    expect(uploadBatch).not.toHaveBeenCalled();
  }
);

it('rechecks a suppressed receipt when returning from Trash even after the destination disappeared', async () => {
  const [item] = galleryFixture(1);
  const movedTo = { mediaId: 'family-photo', groupId: 'family', contentVersion: 'same' };
  const check = vi.fn(async ({ assets }) => ({
    personalGroupId: 'personal',
    results: response(assets, 'in-server-trash').results.map((result) => ({
      ...result,
      receiptId: 'receipt',
      movedTo,
    })),
  }));
  await saveDeviceMediaStatusCache('server', 'account', [
    { ...target, item, status: 'in-server-trash', receiptId: 'receipt', mediaId: 'personal-photo' },
  ]);
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.updates[item.id]).toMatchObject({ status: 'in-server-trash', movedTo });
  session.update([]);
  session.update([item]);
  await vi.advanceTimersByTimeAsync(150);
  expect(check).toHaveBeenCalledOnce();
});

it('keeps an off-page server photo visible after a same-size edit to its companion', async () => {
  const item = withCompanion('raw', 'other');
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'copy' }]);
  const members = item.components.map(({ platformAssetId: id, filename, size, modificationTime, changeVersion }) => ({
    id,
    uri: 'file:///sdcard/DCIM/Camera/' + filename,
    size,
    modificationTime,
    changeVersion,
  }));
  cameraRollMembers.mockResolvedValue(members);
  const find = () => findGalleryReservations(target, ['copy'], new Set());
  expect((await find()).has('copy')).toBe(true);
  expect(cameraRollMembers.mock.lastCall[0].sort()).toEqual(['one', 'other']);
  members[1].changeVersion += ':edit';
  expect((await find()).has('copy')).toBe(false);
  expect(nativeHash).not.toHaveBeenCalled();
});

it('reuses Gallery reservations until pairing evidence changes', async () => {
  const [first] = galleryFixture(1);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const read = vi.fn(() => 'copy');
  const index = [
    {
      get id() {
        return read();
      },
      type: 'photo',
      serverId: target.serverId,
      time: 1,
    },
  ];
  const device = {
    items: [first],
    permission: { granted: true },
    statuses: {},
    timeline: [{ id: first.id, assetId: first.platformAssetId, time: 1 }],
    mediaIds: { [first.id]: 'copy' },
  };
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations({ ...device, mediaIds: { ...device.mediaIds } }, server, [], 'home', index);
  });
  await render();
  expect([...state.reserved]).toEqual(['copy']);
  read.mockClear();
  await render();
  expect(read).not.toHaveBeenCalled();
  device.mediaIds = {};
  device.statuses[first.id] = 'local-only';
  await render();
  expect(state.reserved.size).toBe(0);
});

it('drops late Gallery reservations after a permission change, invalidation or account switch', async () => {
  const [first, later] = galleryFixture(2);
  const member = {
    id: '1',
    uri: 'file:///sdcard/DCIM/Camera/1.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: first.changeVersion,
  };
  await cacheVerifiedDeviceMediaItems([{ ...target, item: later, mediaId: 'copy' }]);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const photos = [{ id: 'copy', type: 'photo', serverId: target.serverId }];
  const device = { items: [first], hasMore: true, permission: { granted: true }, statuses: {}, mediaIds: {} };
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(delayed.promise).mockResolvedValue([member]);
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations(device, server, photos);
  });
  await render();
  expect(state.pending).toBe(true);
  server.client.account = { id: 'other' };
  await render();
  await act(async () => delayed.resolve([member]));
  expect(state.reserved.size).toBe(0);
  server.client.account = { id: target.accountId };
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  device.items = [];
  device.permission.granted = false;
  await render();
  expect(state.reserved.size).toBe(0);
  device.items = [{ ...first }];
  device.permission.granted = true;
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  cameraRollMembers.mockResolvedValueOnce([]);
  device.revision = 1;
  await render();
  expect(state.reserved.has('copy')).toBe(false);
  device.items = [{ ...first }];
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  const beforeRefresh = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(beforeRefresh.promise).mockResolvedValueOnce([]);
  device.revision++;
  await render();
  expect(state.pending).toBe(true);
  device.revision++;
  await render();
  await act(async () => beforeRefresh.resolve([member]));
  expect(state.reserved.size).toBe(0);
  device.revision++;
  device.items = [{ ...first }];
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  const changed = await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['copy']);
  await act(async () => refresh.publishDeviceMediaStatuses(target, changed));
  expect(state.reserved.size).toBe(0);
});

it('releases unrelated rows before membership finishes and keeps a candidate until its check settles', async () => {
  const [first, later] = galleryFixture(2);
  await cacheVerifiedDeviceMediaItems([{ ...target, item: later, mediaId: 'known' }]);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(delayed.promise);
  const device = { items: [first], hasMore: true, permission: { granted: true }, statuses: {}, mediaIds: {} };
  const remote = (id, name, groupId = 'home') => ({ id, name, type: 'photo', groupId, serverId: target.serverId });
  const photos = [
    remote('known', 'renamed.jpg'),
    remote('other', 'unrelated.jpg'),
    remote('plausible', first.filename),
    remote('family', first.filename, 'shared'),
    { ...remote('second', first.filename), serverId: 'different' },
  ];
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations(device, server, photos, 'home');
  });
  await render();
  expect([...state.reserved]).toEqual(['known', 'plausible']);
  await advance(230);
  photos.push(remote('more', 'unrelated-2.jpg'));
  await render();
  expect([...state.reserved]).toEqual(['known', 'plausible']);
  await advance(80);
  expect([...state.reserved]).toEqual(['plausible']);
  await advance(150);
  expect([...state.reserved]).toEqual(['plausible']);
  expect([...galleryChecks(state.checks).keys()]).toEqual([first.id]);
  device.statuses[first.id] = 'local-only';
  await render();
  expect(state.reserved.size).toBe(0);
  expect(cameraRollMembers).toHaveBeenCalledOnce();
  await act(async () =>
    delayed.resolve([
      {
        id: '1',
        uri: 'file:///sdcard/DCIM/Camera/1.jpg',
        size: 3,
        modificationTime: 42,
        changeVersion: 'primary:volume:1:1',
      },
    ])
  );
  expect([...state.reserved]).toEqual(['known']);
  device.items.push(later);
  device.hasMore = false;
  device.restoring = new Set(['1']);
  await render();
  expect([...state.reserved]).toEqual(['known']);
  device.restoring.clear();
  await render();
  expect(state.reserved.size).toBe(0);
});

it('publishes D + O in every indexed frame across cold checks, a date edit, a size collision and a warm reopen', async () => {
  const originals = galleryFixture(145).map((item, i) => (i === 143 ? item : photo({ id: String(i), size: 200 + i })));
  const displaced = originals[143];
  const local = originals.map(({ id, platformAssetId, size }, i) => ({
    id,
    assetId: platformAssetId,
    time: 1000 - i,
    mainSize: size,
  }));
  const remote = (id, mainSize, time, serverId = target.serverId) => ({
    id,
    type: 'photo',
    groupId: 'personal',
    serverId,
    mainSize,
    time,
  });
  const index = [
    remote('media', 3, 5000),
    remote('same-size', 3, 4999),
    remote('other', 99, 4998),
    remote('media', 3, 4997, 'away'),
    { ...remote('media', undefined, 4996), type: 'album' },
    remote('deep', 289, 911),
  ];
  const page = vi.fn(async ({ cameraRollIds }) => ({
    permission: { granted: true, accessPrivileges: 'all' },
    items: cameraRollIds
      ? originals.filter((item) => cameraRollIds.includes(item.platformAssetId))
      : originals.slice(0, 40),
    companions: { access: 'all', groups: new Map() },
    nextCursor: cameraRollIds ? null : 'more',
  }));
  const delayed = Promise.withResolvers();
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    page,
    async () => local
  );
  check.mockImplementationOnce(async ({ assets }) => {
    await delayed.promise;
    return response(assets);
  });
  const frames = [];
  let demand, reservations, timeline;
  const render = renderHook(() => {
    const state = useDeviceMediaGallery({ enabled: true, server, wanted: demand?.device, checks: demand?.checks });
    reservations = useGalleryPairReservations(state, server, [], 'personal', index);
    const matches = new Map(Object.entries(state.mediaIds).filter(([, id]) => id));
    for (const row of local) {
      if (reservations.offPage.has(row.assetId)) matches.set(row.id, reservations.offPage.get(row.assetId));
    }
    timeline = galleryTimeline(index, state.timeline ?? [], server.id, matches, undefined, reservations.reserved);
    if (state.timeline)
      frames.push(timeline.entries.map((entry) => entry.serverId + ':' + entry.type + ':' + entry.id));
  });
  await render({ key: 'cold' });
  const checks = galleryChecks(reservations.checks, timeline, 0, 15);
  expect([...checks.keys()]).toEqual([displaced.id]);
  demand = galleryDemand(timeline, 0, checks);
  expect(demand.device).toContain(displaced.platformAssetId);
  expect(demand.device).not.toContain('141');
  await render({ key: 'cold' });
  await advance(5000);
  expect(check).toHaveBeenCalledOnce();
  expect(timeline.index.has('server:media')).toBe(false);
  expect(timeline.index.has('server:same-size')).toBe(false);
  expect(timeline.index.has('server:other')).toBe(true);
  expect(timeline.index.has('away:media')).toBe(true);
  expect(timeline.index.has('server:album:media')).toBe(true);
  await act(async () => delayed.resolve());
  expect(timeline.index.get('server:media')).toBe(timeline.index.get('device:' + displaced.id));
  expect(timeline.index.has('server:same-size')).toBe(true);
  const settled = frames.at(-1);
  expect(settled).toHaveLength(149);
  await render({ key: 'warm' });
  await advance(500);
  expect(check).toHaveBeenCalledOnce();
  expect(frames.at(-1)).toEqual(settled);
  for (const frame of frames) {
    expect(frame).not.toContain('server:photo:media');
    expect(frame).not.toContain('server:photo:deep');
    expect(frame.filter((key) => key.startsWith('device:'))).toEqual(
      local.map(({ id }) => 'device:device-photo:' + id)
    );
  }
});

it('releases an indexed server photo when its only candidate disappears before the direct read', async () => {
  const [first, gone] = galleryFixture(2);
  const index = [{ id: 'media', type: 'photo', serverId: target.serverId, time: 10, mainSize: 4 }];
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async ({ cameraRollIds }) => ({
      permission: { granted: true, accessPrivileges: 'all' },
      items: cameraRollIds ? [] : [first],
      companions: { access: 'all', groups: new Map() },
      nextCursor: cameraRollIds ? null : 'more',
    }),
    async () => [
      { id: first.id, assetId: first.platformAssetId, time: 8, mainSize: 3 },
      { id: gone.id, assetId: gone.platformAssetId, time: 7, mainSize: 4 },
    ]
  );
  let reservations;
  const render = renderHook(({ wanted }) => {
    const state = useDeviceMediaGallery({ enabled: true, server, wanted });
    reservations = useGalleryPairReservations(state, server, [], 'personal', index);
  });
  await render();
  expect(reservations.reserved.has('media')).toBe(true);
  await render({ wanted: [gone.platformAssetId] });
  expect(reservations.reserved.size).toBe(0);
  expect(check).not.toHaveBeenCalled();
});

it('releases failed candidates under limited access without immediately repeating the check', async () => {
  const [item] = galleryFixture(1);
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async () => ({
      permission: { status: 'limited', granted: true },
      items: [item],
      nextCursor: null,
    })
  );
  check.mockRejectedValue(new Error('offline'));
  const photos = [{ id: 'media', type: 'photo', serverId: target.serverId, mainSize: item.size }];
  let state, reservations;
  const render = renderHook(({ checks }) => {
    state = useDeviceMediaGallery({ enabled: true, server, checks });
    reservations = useGalleryPairReservations(state, server, photos);
  });
  await render({ checks: [] });
  expect(reservations.reserved.has('media')).toBe(true);
  await act(async () => state.onVisibleDeviceIds([item.id]));
  await render({ checks: [...galleryChecks(reservations.checks).keys()] });
  await advance(100);
  expect(reservations.reserved.size).toBe(0);
  expect(state.mediaIds[item.id]).toBeUndefined();
  await render({ checks: [...galleryChecks(reservations.checks).keys()] });
  await advance(1000);
  expect(check).toHaveBeenCalledOnce();
  expect(cameraRollMembers).not.toHaveBeenCalled();
});

it('lets the next Camera Roll page paint while an earlier pair is restoring', async () => {
  const [first, second] = galleryFixture(2);
  const full = { ...first, components: [{ ...first.components[0], uri: 'content://first' }] };
  await cacheVerifiedDeviceMediaItems([{ ...target, item: full, mediaId: 'match' }]);
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const light = { ...full, components: [{ ...full.components[0], size: null }] };
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async ({ cursor }) => ({
      items: [cursor ? second : light],
      nextCursor: cursor ? null : 'more',
      permission: { granted: true },
    })
  );
  const photos = ['match', 'remote'].map((id) => ({ id, type: 'photo', serverId: target.serverId }));
  const frames = [];
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const { reserved } = useGalleryPairReservations(state, server, photos);
    frames.push([
      ...state.items.map((item) => item.id),
      ...photos.filter(({ id }) => !reserved.has(id)).map(({ id }) => id),
    ]);
  });
  await render();
  expect(frames.at(-1)).toEqual([first.id, 'remote']);
  expect(state.loading).toBe(false);
  await act(async () => state.loadMore());
  expect(frames.at(-1)).toEqual([first.id, second.id, 'remote']);
  await act(async () => delayed.resolve(3));
  expect(state.mediaIds[first.id]).toBe('match');
  expect(frames.flat()).not.toContain('match');
  expect(check).not.toHaveBeenCalled();
});

it('keeps the same verified prefix across independently delayed server and Camera Roll pages', async () => {
  const originals = galleryFixture(127);
  const member = (id) => ({
    id,
    uri: 'file:///storage/emulated/0/DCIM/Camera/' + id + '.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: 'primary:volume:1:1',
  });
  const cloud = originals.map(({ platformAssetId }, i) => ({
    id: 'm' + platformAssetId,
    type: 'photo',
    serverId: target.serverId,
    createdAt: new Date(500 - i),
  }));
  await cacheVerifiedDeviceMediaItems(originals.map((item, i) => ({ ...target, item, mediaId: cloud[i].id })));
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockImplementation(async (ids) => ids.map(member)).mockReturnValueOnce(delayed.promise);
  const page = vi.fn(async (options) => libraryPage(originals, options));
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } =
    await mountDeviceGallery(page);
  const frames = [];
  let state;
  const show = renderHook(({ count }) => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const photos = cloud.slice(0, count);
    const { reserved } = useGalleryPairReservations(state, server, photos);
    const { items } = mergeGalleryFeedSources([
      { id: 'server', items: photos, hasMore: count < cloud.length, pending: false },
      {
        id: 'device',
        items: state.items.map(({ id }, i) => ({
          type: 'device-photo',
          serverId: 'device',
          id,
          createdAt: new Date(200 - i),
        })),
        hasMore: state.hasMore,
        pending: state.loading,
        showAllLoaded: true,
      },
    ]);
    frames.push(
      mergeGalleryPairs(
        items,
        server.id,
        state.mediaIds,
        (remote, local) => ({ ...remote, deviceId: local.id, createdAt: local.createdAt }),
        reserved,
        photos
      ).map((tile) => [tile.deviceId ?? tile.id, +tile.createdAt])
    );
  });
  await show({ count: 60 });
  expect(cameraRollMembers.mock.calls[0][0]).toHaveLength(20);
  await act(async () => delayed.resolve(cameraRollMembers.mock.calls[0][0].map(member)));
  await show({ count: 120 });
  await act(async () => state.loadMore());
  await show({ count: 127 });
  await act(async () => state.loadMore());
  await act(async () => state.loadMore());
  const expected = originals.map(({ id }, i) => [id, 200 - i]);
  let published = 0;
  for (const frame of frames) {
    expect(frame).toEqual(expected.slice(0, frame.length));
    expect(frame.length).toBeGreaterThanOrEqual(published);
    published = frame.length;
  }
  expect(frames.at(-1)).toEqual(expected);
  expect(page).toHaveBeenCalledTimes(4);
  expect(cameraRollMembers.mock.calls.map(([ids]) => ids.length)).toEqual([20, 60, 7]);
  expect(check).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('keeps limited rows usable, retries the failed cursor and isolates overlapping loads across accounts', async () => {
  const [first, second, third] = galleryFixture(3);
  const permission = { status: 'limited', granted: true };
  const initial = { permission, items: [first], nextCursor: 'more' };
  const old = Promise.withResolvers();
  const current = Promise.withResolvers();
  const page = vi
    .fn()
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(current.promise)
    .mockResolvedValueOnce({ permission, items: [], nextCursor: null, error: 'enumeration-failed' })
    .mockResolvedValueOnce({ permission, items: [second, third], nextCursor: 'repeat' })
    .mockResolvedValueOnce({ permission, items: [], nextCursor: 'repeat' })
    .mockResolvedValueOnce({ permission: { granted: false }, items: [], nextCursor: null, error: 'permission-denied' });
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(page);
  let state;
  const beginLoad = () =>
    act(async () => {
      void state.loadMore();
    });
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
  });
  await render();
  await beginLoad();
  expect(state.loadingMore).toBe(true);
  expect(state.items).toEqual([first]);
  server.client.account = { id: 'other' };
  await render();
  await beginLoad();
  expect(page).toHaveBeenCalledTimes(4);
  await act(async () => old.resolve({ permission, items: [third], nextCursor: null }));
  await beginLoad();
  expect(page).toHaveBeenCalledTimes(4);
  expect(state.items).toEqual([first]);
  await act(async () => current.resolve({ permission, items: [first, second], nextCursor: 'last' }));
  expect(state.items).toEqual([first, second]);
  await act(async () => state.loadMore());
  expect(state.error).toBe('load');
  expect(state.items).toEqual([first, second]);
  expect(state.hasMore).toBe(true);
  await act(async () => state.refresh());
  expect(page.mock.calls.map(([options]) => options.cursor)).toEqual([
    undefined,
    'more',
    undefined,
    'more',
    'last',
    'last',
  ]);
  expect(state.items).toEqual([first, second, third]);
  await act(async () => state.loadMore());
  expect(state.error).toBe('load');
  expect(state.items).toEqual([first, second, third]);
  await act(async () => state.refresh());
  expect(state.items).toEqual([]);
  expect(state.permission.granted).toBe(false);
  expect(state.hasMore).toBe(false);
  expect(check).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('publishes one tile from the first cold frame across relaunch, staggered pages and upload refresh', async () => {
  const [first, second] = galleryFixture(2);
  const light = (item) => ({ ...item, components: item.components.map((part) => ({ ...part, size: null })) });
  const page = vi.fn(async ({ cursor }) => ({
    permission: { granted: true },
    items: [light(cursor ? second : first)],
    nextCursor: cursor ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } =
    await mountDeviceGallery(page);
  const remote = (id) => ({ id, serverId: 'server', type: 'photo', mainSize: 3, createdAt: new Date(500) });
  const photos = [remote('media')];
  let state;
  const frames = [];
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const { reserved } = useGalleryPairReservations(state, server, photos);
    const mixed = mergeGalleryFeedSources([
      { id: 'server', items: photos, hasMore: false, pending: false },
      {
        id: 'device',
        items: state.items.map(({ id }) => ({
          id,
          serverId: 'device',
          type: 'device-photo',
          createdAt: new Date(id === first.id ? 200 : 100),
        })),
        hasMore: state.hasMore,
        pending: state.loading && !state.items.length,
      },
    ]);
    frames.push(
      mergeGalleryPairs(
        mixed.items,
        'server',
        state.mediaIds,
        (photo, local) => ({
          ...photo,
          deviceId: local.id,
        }),
        reserved
      ).map((tile) => tile.deviceId ?? tile.id)
    );
  });
  const visible = async (...ids) => {
    await act(async () => state.onVisibleDeviceIds(ids));
    await advance(100);
  };
  await render({ key: 'cold' });
  expect(frames.at(-1)).toEqual([first.id]);
  expect(frames.flat()).not.toContain('media');
  expect(check).not.toHaveBeenCalled();
  await visible(first.id);
  expect(frames.at(-1)).toEqual([first.id]);
  expect(check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
  frames.length = 0;
  await render({ key: 'warm' });
  await visible(first.id);
  await visible();
  await visible(first.id);
  expect(frames.at(-1)).toEqual([first.id]);
  const painted = frames.slice(frames.findIndex((frame) => frame.length));
  expect(painted.every((frame) => frame.length === 1 && frame[0] === first.id)).toBe(true);
  await cacheVerifiedDeviceMediaItems([{ ...target, item: second, mediaId: 'later' }]);
  await act(async () => state.loadMore());
  expect(frames.at(-1)).toEqual([first.id, second.id]);
  photos.push(remote('later'));
  await render({ key: 'warm' });
  await visible(second.id);
  await cacheVerifiedDeviceMediaItems([{ ...target, item: second, mediaId: 'later' }]);
  await act(async () => refresh.publishDeviceMediaStatuses(target, [second.platformAssetId]));
  await advance(100);
  expect(frames.at(-1)).toEqual([first.id, second.id]);
  expect(frames.flat()).not.toContain('later');
  expect(check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
  const changed = await invalidateDeviceMediaMatches('server', 'account', ['media']);
  await act(async () => refresh.publishDeviceMediaStatuses(target, changed));
  expect(state.mediaIds[first.id]).toBeUndefined();
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[first.id])).toBeUndefined();
  expect(state.mediaIds[second.id]).toBe('later');
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[second.id])).toBe('on-server');
  server.client.account = { id: 'other' };
  await render({ key: 'warm' });
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[second.id])).toBeUndefined();
  expect(state.mediaIds[second.id]).toBeUndefined();
  expect(state.mediaIds[first.id]).toBeUndefined();

  // Expiry can happen offscreen, before a visible job has a chance to publish.
  await cacheVerifiedDeviceMediaItems([{ ...target, accountId: 'other', item: first, mediaId: 'media' }]);
  await render({ key: 'other' });
  expect(state.statuses[first.id]).toBe('on-server');
  await advance(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  await render({ key: 'other' });
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[first.id])).toBeUndefined();
  expect(state.mediaIds[first.id]).toBeUndefined();
});

it('keeps a verified pair visible through manual refresh and releases it on a changed answer', async () => {
  const [item] = galleryFixture(1);
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'media' }]);
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(async () => ({
    permission: { granted: true },
    items: [item],
    nextCursor: null,
  }));
  let state;
  const frames = [];
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    if (state.items.length) frames.push(state.mediaIds[item.id]);
  });
  await render();
  await act(async () => state.onVisibleDeviceIds([item.id]));
  await advance(100);
  expect(check).not.toHaveBeenCalled();
  await act(async () => state.refresh());
  expect(state.mediaIds[item.id]).toBe('media');
  await advance(100);
  expect(check).toHaveBeenCalledOnce();
  expect(frames.every((mediaId) => mediaId === 'media')).toBe(true);

  check.mockRejectedValueOnce(new Error('offline'));
  await act(async () => state.refresh());
  await advance(100);
  expect(state.statuses[item.id]).toBe('stale');
  expect(state.mediaIds[item.id]).toBe('media');

  check.mockImplementationOnce(async ({ assets }) => response(assets, 'local-only'));
  await act(async () => state.refresh());
  await advance(100);
  expect(state.statuses[item.id]).toBe('local-only');
  expect(state.mediaIds[item.id]).toBeUndefined();
});

it('keeps fresh lightweight badges during repeated reverse scroll and checks changed companions', async () => {
  const [one, two, companion] = galleryFixture(3);
  const item = { ...one, components: [...one.components, { ...companion.components[0], role: 'raw', size: null }] };
  const session = gallerySession();
  session.update([item, two]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].status).toBe('on-server');
  const calls = session.check.mock.calls.length;
  for (let i = 0; i < 5; i++) {
    session.update([two]);
    session.update([structuredClone(item)]);
    await vi.advanceTimersByTimeAsync(10);
    expect(session.badge(item)).toBe('on-server');
    await vi.advanceTimersByTimeAsync(90);
    expect(session.badge(item)).toBe('on-server');
  }
  expect(session.check).toHaveBeenCalledTimes(calls);
  expect(nativeHash).toHaveBeenCalledTimes(3);
  session.update([]);
  bytesByUri.set(companion.uri, Uint8Array.of(1, 2, 3, 4));
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'local-only'));
  session.update([item]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].status).toBe('local-only');
  expect(nativeHash).toHaveBeenCalledTimes(4);
});

it('reads only affected visible assets for a burst and drops a delayed check after a commit', async () => {
  const items = galleryFixture(100);
  const session = gallerySession();
  const slow = Promise.withResolvers();
  session.check.mockReturnValueOnce(slow.promise);
  session.update(items.slice(0, 4));
  await vi.advanceTimersByTimeAsync(100);
  getAllAsync.mockClear();
  for (const item of items) {
    await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'new-' + item.id }]);
    await session.reload([item.platformAssetId]);
  }
  expect(readsOf('statuses').map((args) => JSON.parse(args.at(-1)))).toEqual([['0'], ['1'], ['2'], ['3']]);
  slow.resolve(response(session.check.mock.calls[0][0].assets, 'local-only'));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[items[0].id]).toMatchObject({ status: 'on-server', mediaId: 'new-' + items[0].id });
});

it('keeps failed cache reads and unavailable photos out of local-only results', async () => {
  const [unreadable, missing] = galleryFixture(2);
  const session = gallerySession();
  getAllAsync.mockRejectedValueOnce(new Error('cache unavailable'));
  session.update([unreadable]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(unreadable)).toBe('unknown');
  expect(session.failed).toHaveBeenCalledExactlyOnceWith([unreadable.id]);

  nativeHash.mockResolvedValueOnce(null);
  session.update([unreadable, { ...missing, availability: 'unavailable' }], 'refresh');
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(unreadable)).toBe('unavailable');
  expect(session.badge(missing)).toBe('unavailable');
  expect(session.check).not.toHaveBeenCalled();
});

it('hides provisional evidence during detail reads and keeps stale reasons offline or after a failure', async () => {
  const [item, other] = galleryFixture(2);
  await saveDeviceMediaStatusCache('server', 'account', [
    { item, installationId: 'installation', status: 'in-server-trash' },
  ]);
  item.components[0].size = null;
  const offline = gallerySession({ online: false });
  offline.update([item, other]);
  await vi.advanceTimersByTimeAsync(100);
  expect(offline.updates[item.id]).toEqual({ status: 'stale', previous: 'in-server-trash' });
  expect(offline.badge(item)).toBe('stale');
  expect(offline.badge(other)).toBeUndefined();
  expect(offline.check).not.toHaveBeenCalled();
  const session = gallerySession();
  session.update([item]);
  readInfo.mockClear();
  await vi.advanceTimersByTimeAsync(15);
  expect(session.updates[item.id]).toEqual({ status: 'checking', previous: 'in-server-trash' });
  expect(session.badge(item)).toBeUndefined();
  expect(readInfo).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(item)).toBe('in-server-trash');
  expect(session.check).not.toHaveBeenCalled();
  session.check.mockRejectedValueOnce(new Error('offline'));
  session.update([item], new Set([item.id]));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.failed).toHaveBeenCalledOnce();
  expect(session.updates[item.id]).toEqual({ status: 'stale', previous: 'in-server-trash' });
  session.update([]);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  const reconnect = gallerySession();
  reconnect.update([item]);
  await vi.advanceTimersByTimeAsync(15);
  expect(reconnect.badge(item)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(100);
  expect(reconnect.badge(item)).toBe('on-server');
  expect(reconnect.check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
});

it('publishes the next photo during a stalled first read and abandons obsolete HTTP work on scroll', async () => {
  const [slow, fast, next] = galleryFixture(3);
  const digest = Promise.withResolvers();
  const http = Promise.withResolvers();
  nativeHash.mockReturnValueOnce(digest.promise);
  const session = gallerySession();
  session.update([slow, fast]);
  await vi.advanceTimersByTimeAsync(60);
  expect(session.updates[fast.id].status).toBe('on-server');
  expect(session.updates[slow.id].status).toBe('checking');
  session.check.mockReturnValueOnce(http.promise);
  digest.resolve('a'.repeat(64));
  await vi.advanceTimersByTimeAsync(5);
  expect(session.check).toHaveBeenCalledTimes(2);
  session.update([next]);
  await vi.advanceTimersByTimeAsync(60);
  expect(session.updates[next.id].status).toBe('on-server');
  http.resolve(response(session.check.mock.calls[1][0].assets));
  await vi.advanceTimersByTimeAsync(5);
  expect((await readDeviceMediaStatuses('server', 'account', ['0'])).size).toBe(0);
});

it('refreshes only affected matches on Trash, preserving unrelated accounts and component hashes', async () => {
  const [one, two] = galleryFixture(2);
  const session = gallerySession();
  session.update([one, two]);
  await vi.advanceTimersByTimeAsync(100);
  await cacheVerifiedDeviceMediaItems([{ ...target, accountId: 'other', item: one, mediaId: 'media' }]);
  await invalidateDeviceMediaMatches('server', 'account', ['media']);
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'in-server-trash'));
  await session.reload();
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[one.id].status).toBe('in-server-trash');
  expect((await readDeviceMediaStatuses('server', 'other', ['0'])).get('0').observation).toBeTruthy();
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'deleted-on-server'));
  session.update([one, two], new Set([one.id]));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[one.id].status).toBe('deleted-on-server');
  expect(session.updates[two.id].status).toBe('in-server-trash');
  expect(session.check.mock.calls.map(([{ assets }]) => assets.length)).toEqual([2, 2, 1]);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('drops only contradicted matches on content changes, Trash, restore and lost group access', async () => {
  const items = galleryFixture(5);
  const records = items.map((item, index) => ({
    ...target,
    item,
    mediaId: 'm' + index,
    groupId: index === 4 ? 'shared' : 'personal',
    contentVersion: 'same',
    receiptId: 'receipt',
  }));
  await cacheVerifiedDeviceMediaItems([...records, { ...records[0], accountId: 'other' }]);
  await saveDeviceMediaStatusCache('server', 'account', [{ ...records[3], status: 'in-server-trash' }]);
  const reconcile = (evidence, at = Date.now()) => reconcileServerMedia('server', 'account', at, evidence);
  const photo = (id, contentVersion = 'same') => ({ id, type: 'photo', contentVersion, groupId: 'personal' });
  const changed = { items: [photo('m0', 'different'), { ...photo('m1'), version: 'date-edit' }] };
  expect(await reconcile(changed, 0)).toEqual([]);
  expect(await reconcile(changed)).toEqual(['0']);
  expect(await reconcile(changed)).toEqual([]);
  expect(await reconcile({ items: [photo('m2'), photo('m3')], trash: true })).toEqual(['2']);
  expect(await reconcile({ items: [photo('m3')] })).toEqual(['3']);
  expect(await reconcile({ groups: ['personal'] })).toEqual(['4']);
  const rows = await readDeviceMediaStatuses('server', 'account', ['0', '1', '2', '3', '4']);
  expect([...rows.values()].filter((row) => row.observation).map((row) => row.assetId)).toEqual(['1']);
  expect(rows.get('0').receiptId).toBe('receipt');
  expect(await reconcile({ items: [{ ...photo('m1'), groupId: 'another' }] })).toEqual(['1']);
  const offline = gallerySession({ online: false });
  offline.update([items[0]]);
  await vi.advanceTimersByTimeAsync(1);
  expect(offline.updates[items[0].id]).toEqual({ status: 'unknown' });
  expect((await readDeviceMediaStatuses('server', 'other', ['0'])).get('0').observation).toBeTruthy();
});

it('reconciles an interrupted batch without invalidating concurrent commits, edits, Trash or another account', async () => {
  const [partial, success, changed, trash] = galleryFixture(4);
  const records = [
    { item: partial, status: 'partially-backed-up' },
    { item: success, status: 'on-server', mediaId: 'committed', receiptId: 'receipt' },
    { item: changed, status: 'local-only' },
    { item: trash, status: 'in-server-trash' },
  ].map((row) => ({ ...row, installationId: target.installationId }));
  await saveDeviceMediaStatusCache(target.serverId, target.accountId, records);
  await saveDeviceMediaStatusCache(target.serverId, 'other', records);
  const ids = await reconcileUnconfirmedUploads(target, [partial, success, photo({ id: '2', size: 4 }), trash]);
  expect(ids).toEqual(['0']);
  const rows = await readDeviceMediaStatuses('server', 'account', ['0', '1', '2', '3']);
  expect(rows.get('0').observation).toBeNull();
  expect(rows.get('1').receiptId).toBe('receipt');
  for (const id of ['1', '2', '3']) expect(rows.get(id).observation).toBeTruthy();
  expect((await readDeviceMediaStatuses('server', 'other', ['0'])).get('0').observation).toBeTruthy();
  const session = gallerySession();
  session.update([partial, success, changed, trash]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.check.mock.calls.flatMap(([body]) => body.assets.map((asset) => asset.assetId))).toEqual(['0']);
});

it('expires visible answers independently, even if the earliest deadline leaves the viewport', async () => {
  const [first, second] = galleryFixture(2);
  const session = gallerySession();
  session.update([first]);
  await vi.advanceTimersByTimeAsync(1000);
  session.update([first, second]);
  await vi.advanceTimersByTimeAsync(1000);
  session.update([second]);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS - 1500);
  expect(session.check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(session.check.mock.calls.map(([{ assets }]) => assets.map(({ assetId }) => assetId))).toEqual([
    ['0'],
    ['1'],
    ['1'],
  ]);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('rejects a late response for the old version even if the same tile is still visible', async () => {
  const [item] = galleryFixture(1);
  const session = gallerySession();
  const old = Promise.withResolvers();
  session.check.mockReturnValueOnce(old.promise);
  session.update([item]);
  await vi.advanceTimersByTimeAsync(100);
  const edited = photo({ id: '0', modificationTime: 43 });
  session.update([edited]);
  await vi.advanceTimersByTimeAsync(100);
  old.resolve(response(session.check.mock.calls[0][0].assets, 'local-only'));
  await vi.advanceTimersByTimeAsync(1);
  expect(session.updates[item.id].status).toBe('on-server');
  expect((await readDeviceMediaStatuses('server', 'account', ['0'])).get('0')).toMatchObject({
    modificationTime: 43,
    status: 'on-server',
  });
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('shares a pending digest with the runner and detaches Gallery without canceling its backup consumer', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  nativeHash.mockReturnValueOnce(deferred.promise);
  const session = gallerySession();
  session.update([item]);
  await vi.advanceTimersByTimeAsync(50);
  const { run, checkDeviceMedia } = scopedRunner([item]);
  const result = run();
  await vi.advanceTimersByTimeAsync(5);
  session.update([]);
  await vi.advanceTimersByTimeAsync(120);
  expect(cancel).not.toHaveBeenCalled();
  deferred.resolve('a'.repeat(64));
  expect((await result).completed).toBe(true);
  expect(nativeHash).toHaveBeenCalledOnce();
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(session.check).not.toHaveBeenCalled();
  expect((await readDeviceMediaHashes(['0'])).size).toBe(1);
});

it('joins pending verification across consumers but isolates accounts, sources and installations', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  const check = vi.fn(({ assets }) => deferred.promise.then(() => response(assets)));
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  const { run, checkDeviceMedia } = scopedRunner([item]);
  const running = run();
  await vi.advanceTimersByTimeAsync(5);
  session.update([]);
  const other = gallerySession({ accountId: 'other' });
  other.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  expect(other.check).toHaveBeenCalledOnce();
  expect(other.updates[item.id].status).toBe('on-server');
  deferred.resolve();
  expect((await running).completed).toBe(true);
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledOnce();
  expect(session.updates[item.id].status).toBe('checking');
  const hash = await hashDeviceMediaItem(item);
  const cached = await verifyDeviceMedia({ ...target, check }, [hash], () => true);
  expect(cached.get(item.id)?.status).toBe('on-server');
  expect(check).toHaveBeenCalledOnce();
  await verifyDeviceMedia({ ...target, installationId: 'new', check }, [hash], () => true);
  await verifyDeviceMedia(
    { ...target, installationId: 'new', check },
    [{ ...hash, item: { ...hash.item, sourceAlbums: [{ id: 'elsewhere' }] } }],
    () => true
  );
  expect(check).toHaveBeenCalledTimes(3);
});

it('ignores a detached check, incomplete matches and a late local-only answer after an upload', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  const check = vi.fn(({ assets }) => deferred.promise.then(() => response(assets, 'local-only')));
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  session.update([]);
  deferred.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect((await readDeviceMediaStatuses('server', 'account', ['0'])).size).toBe(0);
  const hash = await hashDeviceMediaItem(item);
  const partial = [
    { ...hash, complete: false },
    { ...hash, componentResults: [] },
  ];
  expect((await verifyDeviceMedia({ ...target, check }, partial, () => true)).size).toBe(0);
  expect(check).toHaveBeenCalledOnce();
  const incomplete = async ({ assets }) => {
    const reply = response(assets);
    reply.results[0].verifiedComponents = 0;
    return reply;
  };
  expect((await verifyDeviceMedia({ ...target, check: incomplete }, [hash], () => true)).size).toBe(0);
  const later = Promise.withResolvers();
  const pending = verifyDeviceMedia(
    { ...target, check: ({ assets }) => later.promise.then(() => response(assets, 'local-only')) },
    [hash],
    () => true
  );
  await vi.advanceTimersByTimeAsync(50);
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'committed' }]);
  later.resolve();
  expect((await pending).get(item.id)).toMatchObject({ status: 'on-server', mediaId: 'committed' });
});

it('records first digest and upload progress once and sums hash durations in an independent snapshot', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
  onTestFinished(() => clock.mockRestore());
  const baseline = startDeviceMediaBaseline();
  baseline.progress(0);
  clock.mockReturnValue(15);
  baseline.digest(11);
  clock.mockReturnValue(20);
  baseline.digest(17);
  clock.mockReturnValue(24);
  baseline.progress(1);
  clock.mockReturnValue(40);
  baseline.progress(100);
  const snapshot = baseline.finish();
  baseline.inspect(1);
  expect(snapshot).toStrictEqual({
    inspected: 0,
    bytesHashed: 0,
    firstDigestMs: 5,
    hashMs: 7,
    firstProgressMs: 14,
    elapsedMs: 30,
  });
});

it.each([undefined, '1'])('replays 100 single-chunk photos with baseline flag %s', async (flag) => {
  readInfo.mockReturnValue(42);
  const items = localPhotos(100);
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', flag);
  const { page, run } = scopedRunner(items);
  const gallery = {
    checkDeviceMedia: vi.fn(async ({ assets }) => response(assets, 'local-only')),
    startDeviceMediaUpload: vi.fn(async ({ assetId }) => ({
      outcome: 'upload',
      session: { id: assetId, components: [{ position: 0, id: assetId + '-main', bytesReceived: 0 }] },
    })),
    uploadDeviceMediaChunk: vi.fn(async (_session, _component, _offset, file, { onProgress }) => {
      onProgress({ loaded: 0, total: 3 });
      onProgress({ loaded: file.bytes.length, total: 3 });
      return { bytesReceived: file.bytes.length };
    }),
    finalizeDeviceMediaUpload: vi.fn(async (id) => ({ outcome: 'committed', mediaId: `media-${id}` })),
  };
  const options = { client: { gallery }, installationId: target.installationId };
  for (const cold of [true, false]) {
    const baseline = startDeviceMediaBaseline();
    const result = await run({
      ...options,
      baseline,
      uploadBatch: (batch, _scope, prepared) =>
        runDeviceMediaUploadBatch(batch, async (item) => {
          const transfer = await transferDeviceMediaItem({
            ...options,
            baseline,
            item,
            hashed: prepared.get(item.id),
            clientUploadId: item.id,
          });
          const { mediaId } = transfer;
          await cacheVerifiedDeviceMediaItems([{ ...target, item: transfer.hashed.item, mediaId }]);
          return { item, mediaId, status: 'uploaded', result: 'uploaded' };
        }),
    });
    expect(result.completed).toBe(true);
    expect(result.summary.uploaded).toBe(cold ? 100 : 0);
    expect(page).toHaveBeenCalledTimes(1);
    expect(readsOf('hashes')).toHaveLength(cold ? 1 : 0);
    const checks = gallery.checkDeviceMedia.mock.calls.length;
    expect(readsOf('statuses')).toHaveLength(1 + 2 * checks);
    expect(runAsync).toHaveBeenCalledTimes(cold ? 101 + checks : 0);
    expect(readInfo).toHaveBeenCalledTimes(cold ? 100 : 0);
    expect(readBytes).toHaveBeenCalledTimes(cold ? 100 : 0);
    expect(checks).toBe(cold ? 7 : 0);
    expect(gallery.checkDeviceMedia.mock.calls.flatMap(([dto]) => dto.assets)).toHaveLength(cold ? 100 : 0);
    expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(cold ? 100 : 0);
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledTimes(cold ? 100 : 0);
    expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledTimes(cold ? 100 : 0);
    if (flag) {
      expect(baseline.windows()).toMatchObject([{ bytes: cold ? 300 : 0 }]);
      expect(baseline.finish()).toStrictEqual({
        inspected: 100,
        bytesHashed: cold ? 300 : 0,
        firstDigestMs: cold ? expect.any(Number) : null,
        hashMs: cold ? expect.any(Number) : 0,
        firstProgressMs: cold ? expect.any(Number) : null,
        elapsedMs: expect.any(Number),
      });
    } else {
      expect(baseline).toBeUndefined();
    }
    vi.clearAllMocks();
  }
});

it('validates prepared components before transfer and resolves edits, manual uploads and restarts safely', async () => {
  const [main, companion] = galleryFixture(2);
  const item = { ...main, components: [...main.components, { ...companion.components[0], role: 'raw' }] };
  readInfo.mockReturnValue(42);
  const hashed = await hashDeviceMediaItem(item);
  const start = vi.fn(async () => ({ outcome: 'committed', mediaId: 'id', receiptId: 'receipt' }));
  const options = {
    client: { gallery: { startDeviceMediaUpload: start } },
    installationId: 'test',
    clientUploadId: 'same',
  };
  getAllAsync.mockClear();
  const prepared = { ...options, item: hashed.item, hashed };
  nativeHash.mockClear();
  expect(await transferDeviceMediaItem(prepared)).toMatchObject({ receiptId: 'receipt', mediaId: 'id' });
  expect(readsOf('hashes')).toHaveLength(0);
  expect(nativeHash).not.toHaveBeenCalled();
  bytesByUri.set(companion.uri, Uint8Array.of(5, 6, 7, 8));
  await transferDeviceMediaItem(prepared);
  expect(nativeHash).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[1][0].components[1].size).toBe(4);
  expect(start.mock.calls[1][0].components[1].sha256).not.toBe(start.mock.calls[0][0].components[1].sha256);
  await transferDeviceMediaItem({ ...options, item: structuredClone(item) });
  expect(nativeHash).toHaveBeenCalledTimes(4);
  expect(readsOf('hashes')).toHaveLength(0);
  expect(start.mock.calls[2][0]).toEqual(start.mock.calls[1][0]);
  readInfo.mockReturnValue(3000);
  await expect(transferDeviceMediaItem(prepared)).rejects.toThrow('phone.upload.missing');
  expect(start).toHaveBeenCalledTimes(3);
});

it('retries a proxy-rejected whole photo in bounded chunks without restarting the session', async () => {
  const limit = 4 * 1024 * 1024;
  const item = photo({ size: limit + 9 });
  const attempts = [];
  bytesByUri.set(item.uri, new Uint8Array(item.size));
  readInfo.mockReturnValue(42);
  const gallery = {
    startDeviceMediaUpload: vi.fn(async () => ({
      outcome: 'upload',
      session: { id: 'existing', components: [{ position: 0, id: 'main', bytesReceived: 0 }] },
    })),
    uploadDeviceMediaChunk: vi.fn(async (_id, _part, offset, file, { direct }) => {
      attempts.push([offset, file.bytes.length, direct]);
      if (file.bytes.length > limit) throw Object.assign(new Error('too large'), { status: 413 });
      return { bytesReceived: offset + file.bytes.length };
    }),
    finalizeDeviceMediaUpload: vi.fn(async () => ({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' })),
  };
  const result = await transferDeviceMediaItem({
    client: { gallery },
    item,
    clientUploadId: 'proxy',
    installationId: 'installation',
  });
  expect(result.outcome).toBe('committed');
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk.mock.calls.map(([, , , file]) => file.exists)).toEqual([true, false, false]);
  expect(attempts).toEqual([
    [0, item.size, true],
    [0, limit, false],
    [limit, 9, false],
  ]);
});

it('resumes at the server offset after a lost response and keeps the collision choice without a prepared hash', async () => {
  const [item] = galleryFixture(1);
  readInfo.mockReturnValue(42);
  const hashed = await hashDeviceMediaItem(item);
  const gallery = {
    startDeviceMediaUpload: vi.fn(async () => ({
      outcome: 'upload',
      session: { id: 'existing', components: [{ position: 0, id: 'main', bytesReceived: 3 }] },
    })),
    uploadDeviceMediaChunk: vi.fn(),
    finalizeDeviceMediaUpload: vi
      .fn()
      .mockRejectedValueOnce(new Error('interrupted'))
      .mockResolvedValueOnce({ outcome: 'collision', collision: { version: 'v1' } })
      .mockResolvedValueOnce({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' }),
  };
  const options = {
    client: { gallery },
    item,
    clientUploadId: 'stable',
    installationId: 'installation',
    collisionPolicy: 'rename',
  };
  await expect(transferDeviceMediaItem({ ...options, hashed })).rejects.toThrow('sync.signIn');
  const result = await transferDeviceMediaItem({ ...options, item: structuredClone(item) });
  expect(result).toMatchObject({ outcome: 'committed', collisionAction: 'rename', receiptId: 'receipt' });
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0]).toEqual(gallery.startDeviceMediaUpload.mock.calls[1][0]);
  expect(gallery.uploadDeviceMediaChunk).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenLastCalledWith(
    'existing',
    {
      conflict: 'rename',
      collisionVersion: 'v1',
    },
    expect.any(AbortSignal)
  );
  // Recovery without a live handoff re-reads the bytes even when metadata is unchanged.
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('skips native hashes and SQLite on web and TV', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  openDatabase.mockClear();
  platform.OS = 'web';
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  platform.OS = 'android';
  platform.isTV = true;
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  expect(nativeHash).not.toHaveBeenCalled();
  expect(openDatabase).not.toHaveBeenCalled();
});

it('reuses hashes across path moves but not in-place edits', async () => {
  const original = photo();
  const moved = photo({ uri: 'file:///moved.jpg' });
  bytesByUri.set(original.uri, Uint8Array.of(1, 2, 3));
  bytesByUri.set(moved.uri, Uint8Array.of(1, 2, 3));
  const first = await hashDeviceMediaItem(original);
  expect(first.complete).toBe(true);
  const getResult = (value) => value.componentResults[0].result;
  expect(getResult(await hashDeviceMediaItem(moved))).toMatchObject({
    status: 'cached',
    sha256: getResult(first).sha256,
  });
  expect(readBytes).toHaveBeenCalledTimes(1);
  bytesByUri.set(moved.uri, Uint8Array.of(1, 2, 3, 4));
  expect(getResult(await hashDeviceMediaItem(moved))).toMatchObject({ status: 'hashed', size: 4 });
  expect(
    getResult(
      await hashDeviceMediaItem({ ...original, components: [{ ...original.components[0], modificationTime: 50 }] })
    )
  ).toMatchObject({ status: 'hashed' });
  expect(readBytes).toHaveBeenCalledTimes(3);
});

it('rejects a stale Android observation before using a same-size cached digest', async () => {
  const item = photo({ modificationTime: 3000 });
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  readInfo.mockReturnValueOnce(3456).mockReturnValueOnce(4000);
  expect((await hashDeviceMediaItem(item)).complete).toBe(true);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  expect(nativeHash).toHaveBeenCalledTimes(1);
});

it('uses provider metadata without opening content through JS, including empty and warm files', async () => {
  const item = photo({ uri: 'content://media/1', size: null });
  bytesByUri.set(item.uri, new Uint8Array());
  readInfo.mockClear();
  const hash = createHash('sha256').digest('hex');
  for (const status of ['hashed', 'cached']) {
    expect(await hashDeviceMediaItem(item)).toMatchObject({
      complete: true,
      componentResults: [{ result: { status, size: 0, sha256: hash } }],
    });
  }
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).toHaveBeenCalledExactlyOnceWith(expect.any(Number), item.uri, 0, 'photo', 42);
  contentSize.mockRejectedValueOnce(new Error('permission revoked'));
  expect(await hashDeviceMediaItem(item)).toMatchObject({ complete: false });
});

it('rejects native failures and malformed digests without poisoning a retry', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  nativeHash
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('a'.repeat(63))
    .mockResolvedValueOnce('F'.repeat(64));
  for (let i = 0; i < 4; i++) {
    expect(await hashDeviceMediaItem(item)).toMatchObject({
      complete: false,
      componentResults: [{ result: { status: 'unresolvable', reason: 'read-error' } }],
    });
    expect(await readDeviceMediaHashes(['photo'])).toHaveProperty('size', 0);
  }
  expect(await hashDeviceMediaItem(item)).toMatchObject({ complete: true });
});

it('requires both local Live Photo components and reuses the cached main photo', async () => {
  platform.OS = 'ios';
  const item = withCompanion('live-photo-video', 'one:live-photo-video');
  const [main, video] = item.components;
  bytesByUri.set(main.uri, Uint8Array.of(1, 2, 3));
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  bytesByUri.set(video.uri, Uint8Array.of(4, 5, 6, 7));
  video.inCloud = true;
  expect((await hashDeviceMediaItem(item)).componentResults[1].result.reason).toBe('in-cloud');
  expect(nativeHash).toHaveBeenCalledTimes(1);
  video.inCloud = false;
  expect(await hashDeviceMediaItem(item)).toMatchObject({
    complete: true,
    componentResults: [
      { role: 'main', result: { status: 'cached', size: 3 } },
      { role: 'live-photo-video', result: { status: 'hashed', size: 4 } },
    ],
  });
  expect(nativeHash).toHaveBeenLastCalledWith(expect.any(Number), video.uri, 4, 'one', 42);
});

it('cancels the active native read, discards late results and skips subsequent components', async () => {
  const item = withCompanion('paired-video', 'video');
  for (const component of item.components) bytesByUri.set(component.uri, new Uint8Array(component.size));
  const controller = new AbortController();
  const startDeviceMediaUpload = vi.fn();
  nativeHash.mockImplementationOnce(async (id) => {
    controller.abort();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledExactlyOnceWith(id));
    return 'a'.repeat(64);
  });
  await expect(
    transferDeviceMediaItem({
      item,
      signal: controller.signal,
      client: { gallery: { startDeviceMediaUpload } },
    })
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(nativeHash).toHaveBeenCalledTimes(1);
  expect(await readDeviceMediaHashes(['one', 'video'])).toHaveProperty('size', 0);
  expect(startDeviceMediaUpload).not.toHaveBeenCalled();
});

it('writes the requested byte range before returning a temporary upload chunk', () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  const chunk = writeDeviceMediaChunk(item.components[0], 1, 1, 'upload');

  expect(chunk.temporary).toBe(true);
  expect(chunk.file.bytes).toEqual(Uint8Array.of(2));
});

it('streams complete phone photos and keeps resumed or larger transfers bounded', () => {
  const size = 20 * 1024 * 1024;
  for (const uri of ['file:///camera.jpg', 'content://camera/1']) {
    const part = photo({ uri, size }).components[0];
    bytesByUri.set(uri, new Uint8Array(size + 1));
    const prepare = (component, offset) => writeDeviceMediaChunk(component, offset, component.size - offset, 'upload');
    const whole = prepare(part, 0);
    expect(whole).toMatchObject({ temporary: false, direct: true, length: size });
    expect(whole.file.bytes).toBe(bytesByUri.get(uri));
    const bounded = { temporary: true, direct: false, length: 4 * 1024 * 1024 };
    expect(prepare(part, 1)).toMatchObject(bounded);
    expect(prepare({ ...part, size: size + 1 }, 0)).toMatchObject(bounded);
    expect(prepare({ ...part, type: 'video' }, 0)).toMatchObject(bounded);
  }
});

it('isolates accounts, merges acknowledgements, and invalidates verified status on size or timestamp changes', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  bytesByUri.set('file:///new.jpg', Uint8Array.of(1, 2, 3));
  const result = { item, status: 'on-server', mediaId: 'media', receiptId: 'receipt' };
  const keys = ['a', 'b', 'c'].map((album) => placementKey('m-' + album, album));
  for (const key of keys.slice(0, 2)) {
    await saveDeviceMediaStatusCache('server', 'account', [{ ...result, placementMappingIds: [key] }]);
  }
  const row = { assetId: item.platformAssetId, version: getDeviceMediaStatusVersion(item), mediaId: 'media' };
  await writeDeviceMediaPlacements('server', 'account', [row], keys[2]);
  for (const mismatch of [{ version: 'old' }, { mediaId: 'other' }]) {
    await writeDeviceMediaPlacements('server', 'account', [{ ...row, ...mismatch }], placementKey('m-d', 'd'));
  }
  expect((await loadStatus(photo({ uri: 'file:///new.jpg' }))).get(item.id)).toMatchObject({
    status: 'on-server',
    mediaId: 'media',
    receiptId: 'receipt',
    placementMappingIds: keys,
    lastVerifiedAt: expect.any(Number),
  });
  expect((await loadStatus(item, 'another-server')).size).toBe(0);
  expect((await loadStatus(item, 'server', 'another-account')).size).toBe(0);
  const history = (await loadStatus(item)).get(item.id).placementMappingIds;
  expect(acknowledgedPlacement(history, { id: 'm-a', targetAlbumId: 'a' })).toBe(true);
  expect(acknowledgedPlacement(history, { id: 'new-mapping', targetAlbumId: 'a' })).toBe(false);
  expect((await loadStatus(photo({ modificationTime: 50 }))).size).toBe(0);
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3, 4));
  for (const size of [4, null]) expect((await loadStatus(photo({ size }))).size).toBe(0);
});

it('keeps durable queue checkpoints across connections without storing transient percentages', async () => {
  await writeDeviceMediaUploadQueue(
    [
      {
        id: 'transfer',
        progress: 49,
        status: 'uploading',
        sessionId: 'session',
        checkpoint: { componentId: 'component', bytesReceived: 200 },
      },
    ],
    []
  );
  const other = new DatabaseSync(path);
  try {
    expect(other.prepare('PRAGMA journal_mode').get().journal_mode).toBe('wal');
    expect(db.prepare('PRAGMA busy_timeout').get().timeout).toBe(5000);
    const { item } = other.prepare('SELECT item FROM upload_queue').get();
    expect(JSON.parse(item)).toEqual({
      id: 'transfer',
      status: 'uploading',
      sessionId: 'session',
      checkpoint: { componentId: 'component', bytesReceived: 200 },
    });
    await writeDeviceMediaUploadQueue([], ['transfer']);
    expect(other.prepare('SELECT item FROM upload_queue').get()).toBeUndefined();
  } finally {
    other.close();
  }
});

it('reuses an unchanged lightweight iOS status without resolving per-asset details', async () => {
  const item = photo();
  await saveDeviceMediaStatusCache('server', 'account', [
    { item, status: 'on-server', mediaId: 'media', receiptId: 'receipt' },
  ]);
  const lightweight = {
    ...item,
    platform: 'ios',
    components: item.components.map((component) => ({
      ...component,
      platform: 'ios',
      detailsResolved: false,
    })),
  };

  await expect(loadStatus(lightweight)).resolves.toHaveProperty('size', 1);
});

function placedPhoto(item) {
  return {
    item,
    status: 'on-server',
    mediaId: 'media',
    receiptId: 'receipt',
    placementMappingIds: ['mapping'],
  };
}

function withCompanion(role, id, modificationTime = 42) {
  const item = photo({ id: 'one' });
  const companion = photo({ id, modificationTime, size: 4 }).components[0];
  companion.role = role;
  companion.filename = role === 'raw' ? 'one.dng' : 'one.mov';
  item.components.push(companion);
  return item;
}

function scopedRunner(items, mappings = []) {
  const page = vi.spyOn(library, 'listDeviceMediaPage').mockResolvedValue({
    items,
    permission: { granted: true, accessPrivileges: 'all' },
    hasMore: false,
  });
  const albums = vi
    .spyOn(library, 'listDeviceMediaAlbums')
    .mockResolvedValue({ permission: { granted: true }, albums: [{ id: 'camera' }, { id: 'other' }] });
  onTestFinished(() => {
    page.mockRestore();
    albums.mockRestore();
  });
  const checkDeviceMedia = vi.fn(async ({ assets }) => response(assets));
  const album = { syncMembership: async (_, { photoIds }) => ({ available: true, photoIds }) };
  const profile = createDefaultSyncProfile({ ...target, personalGroupId: 'group' });
  const run = (options = {}) =>
    runDeviceMediaSync({
      client: { gallery: { checkDeviceMedia }, album },
      installationId: 'installation',
      profile: { ...profile, mappings },
      runId: 'run',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch: vi.fn(),
      ...options,
    });
  return { run, checkDeviceMedia, page };
}

function discoveryHistory(read) {
  const history = vi.spyOn(library, 'deviceMediaHistory').mockReturnValue(read);
  onTestFinished(() => history.mockRestore());
  return history;
}

const fullPermission = { granted: true, accessPrivileges: 'all' };

// Use provider rows, not pre-grouped items. Exercise the real check and transfer
// builders and the same SQLite checkpoint across changes and restarts.
function phoneLibrary(rows) {
  const permission = { status: 'granted', accessPrivileges: 'all' };
  const pages = vi.fn(async ({ first, after = '0' }) => {
    const end = Number(after) + first;
    return { assets: rows.slice(Number(after), end), endCursor: String(end), hasNextPage: end < rows.length };
  });
  let token = 'first';
  let assets = [];
  const versions = new Map();
  const observed = (row) => ({
    ...row,
    size: bytesByUri.get(row.uri)?.length,
    changeVersion: versions.get(row.id) ?? 'primary:volume:1:1',
  });
  cameraRollMembers.mockImplementation(async (ids) => rows.filter((row) => ids.includes(row.id)).map(observed));
  const libraryChanges = vi.fn(async (previous) => ({
    token,
    count: rows.length,
    assets: !previous ? undefined : previous === token ? [] : assets.map(observed),
  }));
  onTestFinished(
    stubNativeModule('expo', {
      requireOptionalNativeModule: () => ({ libraryChanges, cameraRollMembers }),
      requireNativeModule: () => ({ hash: nativeHash }),
    })
  );
  onTestFinished(
    stubNativeModule('expo-media-library/legacy', {
      MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
      SortBy: { creationTime: 'creationTime', modificationTime: 'modificationTime' },
      getPermissionsAsync: async () => permission,
      getAlbumAsync: async () => ({ id: 'camera' }),
      getAssetsAsync: pages,
    })
  );
  readInfo.mockReturnValue(42);
  const checkDeviceMedia = vi.fn(async ({ assets }) => response(assets));
  const uploadBatch = vi.fn();
  const onScopeComplete = vi.fn();
  const run = (options = {}) =>
    runDeviceMediaSync({
      client: { gallery: { checkDeviceMedia } },
      installationId: target.installationId,
      profile: createDefaultSyncProfile(target),
      runId: 'phone',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch,
      onScopeComplete,
      ...options,
    });
  return {
    run,
    permission,
    pages,
    libraryChanges,
    uploadBatch,
    onScopeComplete,
    checkDeviceMedia,
    change: (...changes) => {
      token += 'x';
      for (const row of changes) versions.set(row.id, token);
      assets = changes;
    },
  };
}

function providerRow(filename, bytes = filename, albumId = 'camera') {
  const uri = 'file:///storage/emulated/0/DCIM/Camera/' + filename;
  bytesByUri.set(uri, Buffer.from(bytes));
  return {
    id: filename,
    filename,
    uri,
    albumId,
    creationTime: 42,
    modificationTime: 42,
    mediaType: /\.mov$/i.test(filename) ? 'video' : /\.(xmp|abc)$/i.test(filename) ? 'unknown' : 'photo',
  };
}

it('measures a 40-photo page with 18 visible before backup, on reopen and after two same-size edits', async () => {
  galleryFixture(0);
  const rows = Array.from({ length: 40 }, (_, i) => providerRow('image' + i + '.jpg', Buffer.alloc(1024, i)));
  const { run, change, checkDeviceMedia, uploadBatch, libraryChanges } = phoneLibrary(rows);
  const measure = async () => {
    vi.clearAllMocks();
    const { items } = await library.listDeviceMediaPage({ scope: 'camera-roll', limit: 40, resolveDetails: false });
    const pairs = await restoreGalleryPairs(target, items, () => true);
    const session = gallerySession({ check: checkDeviceMedia });
    session.update(items.slice(0, 18));
    await vi.advanceTimersByTimeAsync(150);
    expect(items.slice(0, 18).every((item) => session.badge(item) === 'on-server')).toBe(true);
    session.update([]);
    const galleryChecks = checkDeviceMedia.mock.calls.length;
    expect((await run()).summary.deduplicated).toBe(40);
    expect(uploadBatch).not.toHaveBeenCalled();
    expect(readInfo).not.toHaveBeenCalled();
    expect(libraryChanges).toHaveBeenCalledTimes(2);
    return {
      restored: Object.keys(pairs).length,
      metadataBatches: cameraRollMembers.mock.calls.length,
      bytes: readBytes.mock.calls.reduce((sum, [length]) => sum + length, 0),
      galleryChecks,
      backupChecks: checkDeviceMedia.mock.calls.length - galleryChecks,
      checkedItems: checkDeviceMedia.mock.calls.flatMap(([dto]) => dto.assets).length,
    };
  };
  expect(await measure()).toEqual({
    restored: 0,
    metadataBatches: 2,
    bytes: 40960,
    galleryChecks: 5,
    backupChecks: 4,
    checkedItems: 40,
  });
  expect(await measure()).toEqual({
    restored: 40,
    metadataBatches: 1,
    bytes: 0,
    galleryChecks: 0,
    backupChecks: 0,
    checkedItems: 0,
  });
  for (const i of [1, 39]) bytesByUri.set(rows[i].uri, Buffer.alloc(1024, 99));
  change(rows[1], rows[39]);
  expect(await measure()).toEqual({
    restored: 38,
    metadataBatches: 1,
    bytes: 2048,
    galleryChecks: 1,
    backupChecks: 1,
    checkedItems: 2,
  });
});

it('hands a fresh local-only Gallery digest to backup without another read or check', async () => {
  galleryFixture(0);
  const { run, checkDeviceMedia, uploadBatch } = phoneLibrary([providerRow('waiting.jpg', 'new')]);
  checkDeviceMedia.mockImplementation(async ({ assets }) => response(assets, 'local-only'));
  const { items } = await library.listDeviceMediaPage({ scope: 'camera-roll', resolveDetails: false });
  const session = gallerySession({ check: checkDeviceMedia });
  session.update(items);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.updates[items[0].id].status).toBe('local-only');
  session.update([]);
  vi.clearAllMocks();
  uploadBatch.mockImplementation(async ([item], _, prepared) => {
    expect(prepared.get(item.id).componentResults[0].result).toMatchObject({
      status: 'cached',
      sha256: createHash('sha256').update('new').digest('hex'),
    });
    return [{ item, status: 'uploaded', result: 'uploaded', mediaId: 'new' }];
  });
  expect((await run()).summary.uploaded).toBe(1);
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
});

it('requires a new digest after a volume reset, uncertain evidence or limited access', async () => {
  const rows = [providerRow('reset.jpg', 'old')];
  const { run, permission, checkDeviceMedia } = phoneLibrary(rows);
  discoveryHistory(async () => undefined);
  await run();
  await run();
  expect(nativeHash).toHaveBeenCalledOnce();
  bytesByUri.set(rows[0].uri, Buffer.from('new'));
  const read = (changeVersion) => cameraRollMembers.mockResolvedValueOnce([{ ...rows[0], size: 3, changeVersion }]);
  read('primary:rebuilt:1:1');
  await run();
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components[0].sha256).toBe(
    createHash('sha256').update('new').digest('hex')
  );
  read(undefined);
  await run();
  read(undefined);
  await run();
  permission.accessPrivileges = 'limited';
  await run();
  expect(nativeHash).toHaveBeenCalledTimes(5);
  expect(checkDeviceMedia).toHaveBeenCalledTimes(5);
});

it('restores a full PhotoKit Live Photo from batch evidence and rechecks both resources on a history gap', async () => {
  platform.OS = 'ios';
  const item = withCompanion('live-photo-video', 'one:live-photo-video');
  const [main, video] = item.components;
  bytesByUri.set(main.uri, Buffer.from('abc'));
  bytesByUri.set(video.uri, Buffer.from('film'));
  let version = 'photo-history-1';
  const row = {
    id: 'one',
    mediaType: 'photo',
    uri: 'ph://one',
    filename: 'one.jpg',
    modificationTime: 42,
    mediaSubtypes: ['livePhoto'],
  };
  const getAssets = async () => ({
    assets: [{ ...row, size: 3, pairedSize: 4, changeVersion: version }],
    hasNextPage: false,
  });
  const getAssetInfoAsync = vi.fn(async (id) =>
    id === 'one'
      ? { ...row, localUri: main.uri, pairedVideoAsset: { id: 'temporary', uri: video.uri, filename: 'one.mov' } }
      : { id, localUri: video.uri, filename: 'one.mov' }
  );
  onTestFinished(stubNativeModule('expo', { requireNativeModule: () => ({ getAssets, hash: nativeHash }) }));
  onTestFinished(
    stubNativeModule('expo-media-library/legacy', {
      MediaType: {},
      SortBy: {},
      getAssetInfoAsync,
      getPermissionsAsync: async () => ({ status: 'granted', accessPrivileges: 'all' }),
    })
  );
  const page = async () => (await library.listDeviceMediaPage({ scope: 'camera-roll', resolveDetails: false })).items;
  const digest = async () => (await library.hashDeviceMediaItems(await page(), { fromListing: true }))[0];
  const cold = await digest();
  expect(cold.complete).toBe(true);
  await cacheVerifiedDeviceMediaItems([{ ...target, item: cold.item, mediaId: 'remote' }]);
  vi.clearAllMocks();
  expect(Object.keys(await restoreGalleryPairs(target, await page(), () => true))).toEqual([cold.item.id]);
  expect((await digest()).componentResults.map(({ result }) => result.status)).toEqual(['cached', 'cached']);
  expect(getAssetInfoAsync).not.toHaveBeenCalled();
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  version = 'new-baseline';
  bytesByUri.set(video.uri, Buffer.from('edit'));
  expect(await restoreGalleryPairs(target, await page(), () => true)).toEqual({});
  expect((await digest()).componentResults.map(({ result }) => result.status)).toEqual(['hashed', 'hashed']);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('verifies a non-adjacent manifest once across Gallery, manual upload, resumed backup and unchanged discovery', async () => {
  const rows = Array.from({ length: 205 }, (_, i) => providerRow('image' + i + '.jpg'));
  for (const { position, filename, bytes } of phoneCompanions) rows[position - 1] = providerRow(filename, bytes);
  const { run, pages, checkDeviceMedia } = phoneLibrary(rows);
  const manifest = phoneCompanions.map(({ filename, role, bytes }) => ({
    role,
    filename,
    size: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }));
  const gallery = [];
  let page;
  do {
    page = await library.listDeviceMediaPage({
      scope: 'camera-roll',
      limit: 40,
      cursor: page?.nextCursor,
      companions: page?.companions,
      resolveDetails: false,
    });
    gallery.push(...page.items);
  } while (page.nextCursor);
  const [main] = manifest;
  expect(gallery).toHaveLength(202);
  const item = gallery.find((i) => i.filename === main.filename);
  const hash = await hashDeviceMediaItem(item);
  const manual = buildDeviceMediaUploadRequest(item, hash, { clientUploadId: 'manual', installationId: 'phone' });
  expect(manual.components).toHaveLength(manifest.length);
  for (const part of manifest) expect(manual.components).toContainEqual(expect.objectContaining(part));
  let live = true;
  expect(
    (
      await run({
        shouldContinue: () => live,
        onStatusesUpdated: () => {
          live = false;
        },
      })
    ).completed
  ).toBe(false);
  expect(db.prepare('SELECT * FROM sync_discovery').get()).toBeUndefined();
  expect((await run()).summary).toMatchObject({ deduplicated: 202, attention: 0 });
  const checked = checkDeviceMedia.mock.calls
    .flatMap(([dto]) => dto.assets)
    .filter((asset) => asset.assetId === main.filename);
  expect(checked).toEqual([
    {
      assetId: main.filename,
      sourceId: 'camera',
      components: manual.components.map(({ role, sha256 }) => ({ role, sha256 })),
    },
  ]);
  expect(db.prepare('SELECT token FROM sync_discovery').get().token).toBe('first');
  pages.mockClear();
  checkDeviceMedia.mockClear();
  expect((await run()).summary).toMatchObject({ deduplicated: 202, attention: 0 });
  expect(pages).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
});

it('reopens the original for late RAW and compound sidecars, then rehashes a same-size companion edit', async () => {
  const rows = [providerRow('late.jpg')];
  const { run, change, checkDeviceMedia } = phoneLibrary(rows);
  await run();
  for (const filename of ['late.DNG', 'late.jpg.xmp']) {
    const row = providerRow(filename);
    rows.push(row);
    change(row);
    expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
    expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toHaveLength(rows.length);
  }
  const edit = rows[2];
  const bytes = Buffer.from('EDIT.jpg.xmp');
  bytesByUri.set(edit.uri, bytes);
  change(edit);
  expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
  expect(checkDeviceMedia.mock.calls).toHaveLength(4);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toContainEqual({
    role: 'sidecar:xmp',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  expect(readBytes).toHaveBeenCalledTimes(4);
  bytesByUri.set(rows[0].uri, Buffer.from('EDIT.jpg'));
  bytesByUri.set(rows[1].uri, Buffer.from('EDIT.DNG'));
  change(rows[0], rows[1]);
  expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
  expect(readBytes).toHaveBeenCalledTimes(6);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toHaveLength(3);
});

it('backs up standalone RAW, calls out missing and unsupported files and retries them after limited access', async () => {
  const rows = [
    providerRow('solo.dng'),
    providerRow('orphan.jpg.xmp'),
    providerRow('bad.abc'),
    providerRow('img.jpg'),
    providerRow('img.xmp'),
  ];
  bytesByUri.delete(rows[4].uri);
  const { run, permission, checkDeviceMedia, onScopeComplete, uploadBatch } = phoneLibrary(rows);
  permission.accessPrivileges = 'limited';
  expect((await run()).summary).toMatchObject({ deduplicated: 1, unsupported: 2, unavailable: 1, incompleteScopes: 1 });
  expect(checkDeviceMedia.mock.calls[0][0].assets).toMatchObject([
    { assetId: 'solo.dng', components: [{ role: 'main' }] },
  ]);
  permission.accessPrivileges = 'all';
  expect((await run()).summary).toMatchObject({ deduplicated: 1, unsupported: 2, unavailable: 1, attention: 3 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
  expect(db.prepare('SELECT * FROM sync_discovery').get()).toBeUndefined();
  rows.push(providerRow('orphan.jpg'), providerRow('bad.jpg'));
  providerRow('img.xmp');
  expect((await run()).summary).toMatchObject({ deduplicated: 4, attention: 0 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('healthy');
  expect(uploadBatch).not.toHaveBeenCalled();
});

function libraryPage(items, { cursor = '0', limit }) {
  const start = Number(cursor);
  const end = start + limit;
  const hasMore = end < items.length;
  return {
    items: items.slice(start, end),
    permission: fullPermission,
    hasMore,
    nextCursor: hasMore ? String(end) : null,
  };
}
const firstUse = { status: 'undetermined', granted: false, accessPrivileges: 'none', canAskAgain: true };

it.each(['android', 'ios'])('matches a full scan after changes, a gap and interrupted %s discovery', async (os) => {
  platform.OS = os;
  const asset = (id) => {
    const item = photo({ id });
    item.platform = item.components[0].platform = os;
    item.id = 'media:' + os + ':' + id;
    item.components[0].identity = os + ':' + id;
    return item;
  };
  const items = [asset('one'), asset('two')];
  const { run, page } = scopedRunner(items);
  const profile = createDefaultSyncProfile(target);
  let token = '1';
  let changes = [];
  const history = discoveryHistory(async (previous) => ({
    token,
    count: os === 'android' ? items.length : undefined,
    permission: fullPermission,
    items: previous ? (previous === token ? [] : changes) : undefined,
    changedIds: previous === token ? [] : changes.map((item) => item.platformAssetId),
  }));
  const checks = [];
  const queue = [];
  const uploaded = new Set();
  const checkDeviceMedia = async ({ assets }) => {
    checks.push(...assets.map((asset) => asset.assetId));
    return {
      results: assets.map(
        (asset) => response([asset], uploaded.has(asset.components[0].sha256) ? 'on-server' : 'local-only').results[0]
      ),
    };
  };
  let active = true;
  const uploadBatch = async (batch, _, hashes) => {
    queue.push(...batch.map((item) => item.platformAssetId));
    for (const item of batch) uploaded.add(hashes.get(item.id).componentResults[0].result.sha256);
    await cacheVerifiedDeviceMediaItems(batch.map((item) => ({ ...target, item, mediaId: 'media' })));
    if (token === '2') active = false;
    return batch.map((item) => ({ item, status: 'uploaded', result: 'uploaded', mediaId: 'media' }));
  };
  const pass = async (id) =>
    run({
      client: { gallery: { checkDeviceMedia } },
      uploadBatch,
      shouldContinue: () => active,
      runId: id,
      progress: await openSyncProgress(profile, target.installationId, id),
    });
  const snapshot = () => db.prepare('SELECT assetId, version, status, mediaId FROM statuses ORDER BY assetId').all();
  const checkpoint = () => db.prepare('SELECT token FROM sync_discovery').get()?.token;
  readInfo.mockReturnValue(42);
  items.forEach((item, i) => bytesByUri.set(item.uri, new Uint8Array([0, 0, i])));
  expect((await pass('seed')).summary.uploaded).toBe(2);
  expect(checkpoint()).toBe('1');
  expect((await pass('warm')).summary.deduplicated).toBe(2);
  expect(page).toHaveBeenCalledTimes(1);
  // A backdated insert tied on modification time. Lose the runtime after commit.
  token = '2';
  const added = asset('older');
  added.creationTime = 0;
  items.push(added);
  bytesByUri.set(added.uri, new Uint8Array([0, 0, 2]));
  changes = [added];
  expect((await pass('resume')).completed).toBe(false);
  expect(checkpoint()).toBe('1');
  active = true;
  expect((await pass('resume')).summary.deduplicated).toBe(3);
  expect(checkpoint()).toBe('2');
  expect(page).toHaveBeenCalledTimes(1);
  // The provider reports a byte edit that preserved both size and timestamp.
  token = '3';
  items[0].components[0].changeVersion = 'same-size-edit';
  bytesByUri.set(items[0].uri, new Uint8Array([0, 0, 3]));
  changes = [items[0]];
  expect((await pass('edit')).summary.uploaded).toBe(1);
  expect(queue).toEqual(['one', 'two', 'older', 'one']);
  expect(checks).toEqual(queue);
  expect(page).toHaveBeenCalledTimes(1);
  token = '4';
  items.splice(1, 1);
  changes = [];
  if (os === 'ios')
    history.mockReturnValueOnce(async (previous) => ({
      token,
      permission: fullPermission,
      items: [],
      changedIds: previous === token ? [] : ['two'],
    }));
  expect((await pass('move')).summary.deduplicated).toBe(2);
  expect(page).toHaveBeenCalledTimes(2);
  const before = snapshot();
  expect(before).toHaveLength(3);
  history.mockReturnValue(async () => undefined);
  expect((await pass('gap')).summary.deduplicated).toBe(2);
  expect(checkpoint()).toBeUndefined();
  expect(page).toHaveBeenCalledTimes(3);
  expect(snapshot()).toEqual(before);
  expect(queue).toHaveLength(4);
});

it('replays a late stale batch without double counting, and isolates account and limited coverage', async () => {
  const items = Array.from({ length: 205 }, (_, id) => photo({ id: String(id) }));
  const { run, page, checkDeviceMedia } = scopedRunner([]);
  page.mockImplementation(async (options) => libraryPage(items, options));
  const history = discoveryHistory(async (previous) => ({
    token: 'saved',
    permission: fullPermission,
    count: items.length,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  await saveDeviceMediaStatusCache(
    'server',
    'account',
    items.map((item, i) => ({
      ...target,
      item,
      status: i === 0 ? 'in-server-trash' : i === 1 ? 'deleted-on-server' : 'on-server',
      mediaId: String(i),
    }))
  );
  const uploadBatch = vi.fn();
  const expected = { deduplicated: 203, excluded: 2, uploaded: 0 };
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect(page).toHaveBeenCalledTimes(3);
  await invalidateDeviceMediaMatches('server', 'account', ['204']);
  bytesByUri.set(items[204].uri, new Uint8Array(3));
  readInfo.mockReturnValue(42);
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect(page).toHaveBeenCalledTimes(6);
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(uploadBatch).not.toHaveBeenCalled();
  page.mockResolvedValueOnce({ items: [], permission: { granted: true, accessPrivileges: 'limited' }, hasMore: false });
  const other = createDefaultSyncProfile({ ...target, accountId: 'other', personalGroupId: 'group' });
  expect((await run({ profile: other })).summary.incompleteScopes).toBe(1);
  expect(page).toHaveBeenCalledTimes(7);
  expect(db.prepare('SELECT count(*) AS n FROM sync_discovery').get().n).toBe(1);
  history.mockReturnValueOnce(async () => undefined);
  page.mockResolvedValueOnce({ items: [], permission: { granted: true, accessPrivileges: 'limited' }, hasMore: false });
  expect((await run()).summary.incompleteScopes).toBe(1);
  expect(db.prepare('SELECT count(*) AS n FROM sync_discovery').get().n).toBe(0);
  expect(db.prepare('SELECT count(*) AS n FROM statuses').get().n).toBe(205);
});

it('regroups a changed companion and checks the full manifest while reusing the original hash', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  const { run, page, checkDeviceMedia } = scopedRunner([live]);
  for (const part of live.components) bytesByUri.set(part.uri, new Uint8Array(part.size));
  readInfo.mockReturnValue(42);
  let token = 'first';
  discoveryHistory(async (previous) => ({
    token,
    permission: fullPermission,
    items: previous === token ? [] : [live],
    changedIds: previous === token ? [] : ['one'],
  }));
  await run();
  await run();
  expect(page).toHaveBeenCalledOnce();
  token = 'second';
  live.components[1].modificationTime = 43;
  await run();
  expect(page).toHaveBeenCalledTimes(2);
  expect(readBytes.mock.calls).toEqual([[3], [4], [4]]);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components.map((part) => part.role)).toEqual([
    'main',
    'paired-video',
  ]);
});

it('keeps mapped membership live across overlap, expiry, server invalidation and an unreliable scan', async () => {
  const item = photo();
  const mapping = albumMapping('album');
  const { run, page, checkDeviceMedia } = scopedRunner([item], [mapping]);
  let present = true;
  const syncMembership = vi.fn(async (_, { photoIds }) => ({ available: true, photoIds: present ? photoIds : [] }));
  const addPhotos = vi.fn();
  const pass = () => run({ client: { gallery: { checkDeviceMedia }, album: { syncMembership, addPhotos } } });
  const read = async (previous) => ({
    token: 'stable',
    permission: fullPermission,
    count: 1,
    items: previous ? [] : undefined,
    changedIds: [],
  });
  const history = discoveryHistory(read);
  bytesByUri.set(item.uri, new Uint8Array(3));
  readInfo.mockReturnValue(42);
  expect((await pass()).summary.deduplicated).toBe(1);
  present = false;
  expect((await pass()).summary).toMatchObject({ deduplicated: 1, missingPlacements: 1 });
  expect(page).toHaveBeenCalledTimes(2);
  expect(syncMembership).toHaveBeenCalledTimes(2);
  expect(checkDeviceMedia).toHaveBeenCalledTimes(1);
  await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['media']);
  await pass();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(2);
  db.prepare('UPDATE statuses SET lastVerifiedAt = ?').run(Date.now() - DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  await pass();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(3);
  expect(nativeHash).toHaveBeenCalledTimes(1);
  expect(addPhotos).not.toHaveBeenCalled();
  history.mockReturnValueOnce(async (previous) =>
    previous === 'stable'
      ? { ...(await read(null)), token: 'gap' }
      : { ...(await read(previous)), token: 'later', changedIds: ['new'] }
  );
  expect((await pass()).summary.incompleteScopes).toBe(1);
  expect(db.prepare('SELECT DISTINCT token FROM sync_discovery').all()).toEqual([{ token: 'stable' }]);
});

async function warmScan() {
  const items = galleryFixture(205);
  await cacheVerifiedDeviceMediaItems(items.map((item) => ({ ...target, item, mediaId: item.platformAssetId })));
  const lightweight = items.map((item) =>
    photo({ id: item.platformAssetId, uri: 'content://' + item.platformAssetId, size: null })
  );
  const { run, page, checkDeviceMedia } = scopedRunner([]);
  page.mockImplementation(async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return libraryPage(lightweight, options);
  });
  const uploadBatch = vi.fn();
  const open = (publish, runId = 'run') =>
    openSyncProgress(createDefaultSyncProfile(target), target.installationId, runId, publish);
  const writes = () => runAsync.mock.calls.filter(([sql]) => sql.includes('INSERT OR REPLACE INTO sync_outcomes'));
  return {
    run: (options) => run({ uploadBatch, ...options }),
    open,
    writes,
    checkDeviceMedia,
    uploadBatch,
    items,
    lightweight,
  };
}

it.each(['slow', 'fast'])('publishes bounded warm counts across pages with %s version checks', async (speed) => {
  const { run, open, writes, checkDeviceMedia, uploadBatch } = await warmScan();
  contentSize.mockImplementation(async (uri) => {
    const index = Number(uri.slice('content://'.length)) % 100;
    if (speed === 'slow') await new Promise((resolve) => setTimeout(resolve, (index + 1) * 10));
    return 3;
  });
  const updates = [];
  const start = Date.now();
  const progress = await open(({ summary }) => {
    if (summary.deduplicated !== (updates.at(-1)?.count ?? 0)) {
      updates.push({ count: summary.deduplicated, ms: Date.now() - start });
    }
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result).toMatchObject({ completed: true, summary: { deduplicated: 205, uploaded: 0, attention: 0 } });
  expect((await open()).summary).toEqual(result.summary);
  expect(readsOf('statuses')).toHaveLength(3);
  expect(contentSize).toHaveBeenCalledTimes(205);
  expect(nativeHash).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(uploadBatch).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(updates.length);
  expect(updates.length).toBeLessThan(15);
  expect(updates.at(-1).ms).toBe(speed === 'slow' ? 2170 : 120);
  expect(updates.map(({ count }) => count)).toEqual(expect.arrayContaining([100, 200, 205]));
  for (const [index, update] of updates.entries()) {
    const previous = updates[index - 1] ?? { count: 0, ms: 0 };
    expect(update.count - previous.count).toBeLessThanOrEqual(25);
    expect(update.ms - previous.ms).toBeLessThanOrEqual(250);
  }
});

it('publishes progress before inspecting every local file on a warm page', async () => {
  const { run, open, lightweight, items } = await warmScan();
  for (const [index, item] of lightweight.entries()) item.components[0].uri = items[index].uri;
  const inspections = [];
  const progress = await open(({ summary }) => {
    if (summary.deduplicated) inspections.push(readInfo.mock.calls.length);
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  expect((await pending).summary.deduplicated).toBe(205);
  expect(inspections[0]).toBe(25);
  expect(readInfo).toHaveBeenCalledTimes(205);
});

it('resumes a paused warm page from durable versions without counting late matches or repeating writes', async () => {
  const { run, open, writes, checkDeviceMedia, uploadBatch } = await warmScan();
  const blocked = Promise.withResolvers();
  contentSize.mockImplementation(async (uri) => (Number(uri.slice('content://'.length)) < 87 ? blocked.promise : 3));
  const controller = new AbortController();
  const progress = await open();
  const pending = run({ progress, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(250);
  expect(progress.summary.deduplicated).toBe(13);
  controller.abort();
  blocked.resolve(3);
  await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ completed: false, waiting: true, summary: { deduplicated: 13 } });
  const restored = await open();
  expect(restored.summary).toEqual(progress.summary);
  const resumed = run({ progress: restored });
  await vi.runAllTimersAsync();
  expect(await resumed).toMatchObject({ completed: true, summary: { deduplicated: 205, attention: 0 } });
  const written = writes().length;
  const repeat = run({ progress: await open() });
  await vi.runAllTimersAsync();
  expect((await repeat).summary).toEqual(restored.summary);
  expect(writes()).toHaveLength(written);
  const fresh = run({ progress: await open(undefined, 'next') });
  await vi.runAllTimersAsync();
  expect((await fresh).summary).toEqual(restored.summary);
  expect(writes()).toHaveLength(written + 9);
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(uploadBatch).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('keeps mixed warm page counts separate from exclusions, changed versions and queued transfers', async () => {
  const { run, open, checkDeviceMedia, uploadBatch, items, lightweight } = await warmScan();
  await saveDeviceMediaStatusCache('server', 'account', [
    { ...target, item: items[0], status: 'in-server-trash' },
    { ...target, item: items[1], status: 'local-only' },
    { ...target, item: items[2], status: 'partially-backed-up' },
    { ...target, item: items[200], status: 'deleted-on-server' },
  ]);
  lightweight[1] = items[1];
  lightweight[2] = items[2];
  await library.hashDeviceMediaItems([items[1], items[2]]);
  readBytes.mockClear();
  lightweight[100] = photo({ id: '100', size: 4 });
  bytesByUri.set(items[100].uri, new Uint8Array(4));
  contentSize.mockResolvedValue(3);
  const progress = await open();
  uploadBatch.mockImplementation(async (batch) => {
    expect(progress.summary).toMatchObject({ deduplicated: 97, pending: 2, excluded: 1 });
    return batch.map((item, index) => ({ item, status: index ? 'failed' : 'uploaded' }));
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  expect((await pending).summary).toMatchObject({
    deduplicated: 201,
    uploaded: 1,
    failed: 1,
    excluded: 2,
    pending: 0,
    uncertain: 0,
    attention: 3,
  });
  expect((await open()).summary).toEqual(progress.summary);
  expect(uploadBatch).toHaveBeenCalledOnce();
  expect(readBytes).toHaveBeenCalledExactlyOnceWith(4);
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(checkDeviceMedia.mock.calls[0][0].assets.map(({ assetId }) => assetId)).toEqual(['100']);
});

function albumMapping(targetAlbumId = 'target', sourceAlbumId = 'camera') {
  return createSyncMapping({ sourceAlbumId, sourceAlbumTitle: 'Camera', targetAlbumId, targetAlbumName: 'Target' });
}

function mappedRunner(items) {
  const { run, page } = scopedRunner([]);
  page.mockImplementation(async (options) => libraryPage(options.scope === 'camera-roll' ? [] : items, options));
  const links = new Set();
  const syncMembership = vi.fn(async (_, { photoIds }) => ({
    available: true,
    photoIds: photoIds.filter((id) => links.has(id)),
  }));
  const addPhotos = vi.fn(async (id, { photoIds }) => {
    for (const photoId of photoIds) links.add(photoId);
    return { id, groupId: 'group', deletedAt: null, photoIds };
  });
  const uploadBatch = vi.fn(async (batch, { mapping }) => {
    const results = batch.map((item) => ({
      item,
      status: 'uploaded',
      result: 'uploaded',
      placement: 'placed',
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
    }));
    for (const { item, mediaId, receiptId } of results) {
      links.add(mediaId);
      await cacheVerifiedDeviceMediaItems([
        {
          ...target,
          item,
          mediaId,
          receiptId,
          placementMappingIds: [placementKey(mapping.id, mapping.targetAlbumId)],
        },
      ]);
    }
    return results;
  });
  const onScopeComplete = vi.fn();
  const reconcile = (mappings) =>
    run({
      profile: { ...createDefaultSyncProfile({ ...target, personalGroupId: 'group' }), mappings },
      client: { album: { syncMembership, addPhotos }, gallery: { checkDeviceMedia: vi.fn() } },
      uploadBatch,
      onScopeComplete,
    });
  return { reconcile, links, syncMembership, addPhotos, uploadBatch, onScopeComplete };
}

const placementWrites = () => runAsync.mock.calls.filter(([sql]) => sql.includes('SET placementMappingIds'));

it.each([1, 205])(
  'checks each target once per page and honors unlinks across runs for %i mapped photos',
  async (count) => {
    const items = localPhotos(count);
    await saveDeviceMediaStatusCache(
      'server',
      'account',
      items.map((item) => ({
        ...target,
        item,
        status: 'local-only',
      }))
    );
    const mapping = albumMapping();
    const overlap = albumMapping('target', 'other');
    const { reconcile, links, syncMembership, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
    const sizes = () => syncMembership.mock.calls.map(([, { photoIds }]) => photoIds.length);
    const pages = count === 1 ? [1] : [100, 100, 5];
    expect((await reconcile([mapping])).summary).toMatchObject({ uploaded: count, attention: 0 });
    expect(sizes()).toEqual([0]);
    expect(placementWrites()).toHaveLength(0);

    vi.clearAllMocks();
    expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: count, attention: 0 });
    expect(sizes()).toEqual(pages);
    expect(placementWrites()).toHaveLength(0);
    expect(uploadBatch).not.toHaveBeenCalled();

    links.delete('0');
    for (let repeat = 0; repeat < 2; repeat++) {
      vi.clearAllMocks();
      expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: count, missingPlacements: 1 });
      expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
      expect(sizes()).toEqual(pages);
      expect(placementWrites()).toHaveLength(0);
      expect(addPhotos).not.toHaveBeenCalled();
      expect(uploadBatch).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    expect((await reconcile([overlap, mapping])).summary.attention).toBe(0);
    expect(sizes()).toEqual(pages);
    expect(addPhotos).toHaveBeenCalledOnce();
    expect(addPhotos.mock.calls[0][1].photoIds).toEqual(['0']);
    expect(placementWrites()).toHaveLength(pages.length);
    expect(uploadBatch).not.toHaveBeenCalled();

    vi.clearAllMocks();
    links.clear();
    expect((await reconcile([mapping, overlap])).summary.missingPlacements).toBe(2 * count);
    expect(sizes()).toEqual(pages);
    expect(addPhotos).not.toHaveBeenCalled();
    expect(placementWrites()).toHaveLength(0);
    expect(uploadBatch).not.toHaveBeenCalled();
  }
);

it('uses fresh upload results only for their own target and keeps a failed placement separate from a receipt', async () => {
  const items = [photo({ id: 'one' }), photo({ id: 'two' })];
  for (const item of items) bytesByUri.set(item.uri, Buffer.from('abc'));
  await saveDeviceMediaStatusCache(
    'server',
    'account',
    items.map((item) => ({ ...target, item, status: 'local-only' }))
  );
  const { reconcile, syncMembership, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
  const first = albumMapping('first');
  const second = albumMapping('second');
  uploadBatch.mockImplementationOnce(async () => {
    const results = items.map((item, index) => ({
      ...target,
      item,
      status: 'uploaded',
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
      placement: index ? 'not-in-target-album' : 'placed',
      placementMappingIds: index ? [] : [placementKey(first.id, 'first')],
    }));
    await cacheVerifiedDeviceMediaItems(results);
    return results;
  });
  const result = await reconcile([first, second]);
  expect(result.summary).toMatchObject({ uploaded: 2, missingPlacements: 1 });
  expect(onScopeComplete.mock.calls.map(([, , outcome]) => outcome.health)).toEqual([
    'healthy',
    'attention',
    'healthy',
  ]);
  expect(syncMembership.mock.calls.map(([id, dto]) => [id, dto.photoIds])).toEqual([
    ['first', []],
    ['second', ['one', 'two']],
  ]);
  expect(addPhotos).toHaveBeenCalledOnce();
  expect(addPhotos.mock.calls[0][0]).toBe('second');
  expect(uploadBatch).toHaveBeenCalledOnce();
  expect(placementWrites()).toHaveLength(1);
});

it('deduplicates media IDs while keeping acknowledgements specific to each account, target and version', async () => {
  const items = [photo({ id: 'one' }), photo({ id: 'two' })];
  const mapping = albumMapping();
  const records = items.map((item) => ({ ...target, item, mediaId: 'media', receiptId: 'receipt' }));
  const history = [placementKey(mapping.id, mapping.targetAlbumId)];
  await cacheVerifiedDeviceMediaItems([
    { ...records[0], accountId: 'other', placementMappingIds: history },
    { ...records[0], placementMappingIds: [placementKey(mapping.id, 'different')] },
    { ...records[1], item: photo({ id: 'two', size: 2 }), placementMappingIds: history },
  ]);
  await cacheVerifiedDeviceMediaItems(records);
  const { reconcile, syncMembership, addPhotos, uploadBatch } = mappedRunner(items);
  expect((await reconcile([mapping])).summary.attention).toBe(0);
  expect(syncMembership.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([['media']]);
  expect(addPhotos.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([['media']]);
  const rows = await readDeviceMediaStatuses('server', 'account', ['one', 'two']);
  for (const row of rows.values()) expect(acknowledgedPlacement(row.placementMappingIds, mapping)).toBe(true);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('checks empty targets once and reports missing sources, deleted targets and revoked access', async () => {
  const { reconcile, syncMembership, onScopeComplete, uploadBatch } = mappedRunner([]);
  syncMembership.mockResolvedValueOnce({ available: false, photoIds: [] }).mockRejectedValueOnce({ status: 403 });
  const result = await reconcile([
    albumMapping('source', 'missing'),
    albumMapping('gone'),
    albumMapping('denied'),
    albumMapping(),
    albumMapping(),
  ]);
  expect(result.summary.incompleteScopes).toBe(3);
  expect(syncMembership.mock.calls.map(([id]) => id)).toEqual(['gone', 'denied', 'target']);
  expect(onScopeComplete.mock.calls.slice(1).map(([, , outcome]) => outcome.error)).toEqual([
    'sync.sourceMissing',
    'sync.albumMissing',
    'sync.albumMissing',
    null,
    null,
  ]);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('keeps verified items and only acknowledges confirmed links after a cross-group rejection or remote Trash', async () => {
  const items = ['present', 'moved', 'trash'].map((id) => photo({ id }));
  const mapping = albumMapping();
  await saveDeviceMediaStatusCache(
    'server',
    'account',
    items.map((item) => ({
      ...target,
      item,
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
      status: item.platformAssetId === 'trash' ? 'in-server-trash' : 'on-server',
    }))
  );
  const { reconcile, links, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
  links.add('present');
  addPhotos.mockRejectedValueOnce({ status: 400, message: 'api.albumsGroupMismatch' });
  expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: 2, missingPlacements: 1, excluded: 1 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
  expect(addPhotos.mock.calls[0][1].photoIds).toEqual(['moved']);
  const rows = await readDeviceMediaStatuses('server', 'account', ['present', 'moved', 'trash']);
  expect(rows.get('present').placementMappingIds).toHaveLength(1);
  expect(rows.get('moved')).toMatchObject({ status: 'on-server', receiptId: 'receipt', placementMappingIds: [] });
  expect(rows.get('trash').placementMappingIds).toHaveLength(0);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('rechecks an interrupted add before retrying and respects an unlink after a status refresh', async () => {
  const item = photo();
  const mapping = albumMapping();
  await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'media', receiptId: 'receipt' }]);
  const { reconcile, links, addPhotos, uploadBatch, onScopeComplete } = mappedRunner([item]);
  addPhotos.mockImplementationOnce(async () => {
    links.add('media');
    throw new TypeError('offline');
  });
  expect(await reconcile([mapping])).toMatchObject({ completed: false, waiting: true });
  expect(onScopeComplete).toHaveBeenCalledOnce(); // Camera Roll only
  expect(placementWrites()).toHaveLength(0);
  expect((await reconcile([mapping])).summary.attention).toBe(0);
  expect(placementWrites()).toHaveLength(1);
  links.clear();
  await saveDeviceMediaStatusCache('server', 'account', [{ ...target, item, status: 'on-server', mediaId: 'media' }]);
  expect((await reconcile([mapping])).summary.missingPlacements).toBe(1);
  expect(addPhotos).toHaveBeenCalledOnce();
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('retains older Live Photo hashes, unrelated rows and queue checkpoints across scoped runs and expiry', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  const outside = photo({ id: 'outside' });
  for (const component of [...live.components, ...outside.components]) {
    bytesByUri.set(component.uri, new Uint8Array(component.size));
  }
  const { run, checkDeviceMedia } = scopedRunner([live]);
  const measure = async () => {
    vi.clearAllMocks();
    expect((await run()).completed).toBe(true);
    return {
      bytes: readBytes.mock.calls.reduce((sum, [length]) => sum + length, 0),
      metadata: readInfo.mock.calls.length,
      writes: runAsync.mock.calls.length,
      checks: checkDeviceMedia.mock.calls.length,
    };
  };
  const cold = await measure();
  await hashDeviceMediaItem(outside);
  const record = { installationId: target.installationId, ...placedPhoto(live) };
  await saveDeviceMediaStatusCache('server', 'account', [record, { ...record, item: outside }]);
  await saveDeviceMediaStatusCache('server', 'other', [{ ...record, mediaId: 'other-media' }]);
  const queued = { id: 'active', status: 'uploading', sessionId: 'session', checkpoint: { bytesReceived: 2 } };
  await writeDeviceMediaUploadQueue([queued], []);
  const older = Date.now() - 60000;
  db.prepare('UPDATE statuses SET lastVerifiedAt = ?').run(older);
  const ids = ['one', 'one:live-photo-video', 'outside'];
  const hashes = await readDeviceMediaHashes(ids);
  const other = await readDeviceMediaStatuses('server', 'other', ids);
  const saved = await readDeviceMediaStatuses('server', 'account', ids);
  const warm = await measure();
  const repeat = await measure();
  expect(await readDeviceMediaHashes(ids)).toEqual(hashes);
  expect(await readDeviceMediaStatuses('server', 'account', ids)).toEqual(saved);
  db.prepare("UPDATE statuses SET lastVerifiedAt = ? WHERE accountId = 'account' AND assetId = 'one'").run(
    older - DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
  );
  const expired = await measure();
  expect(cold).toEqual({ bytes: 7, metadata: 0, writes: 2, checks: 1 });
  expect(warm).toEqual({ bytes: 0, metadata: 0, writes: 0, checks: 0 });
  expect(repeat).toEqual(warm);
  expect(expired).toEqual({ bytes: 0, metadata: 0, writes: 1, checks: 1 });
  expect(hashes.size).toBe(3);
  expect(await readDeviceMediaHashes(ids)).toEqual(hashes);
  expect(await readDeviceMediaStatuses('server', 'other', ids)).toEqual(other);
  const current = await readDeviceMediaStatuses('server', 'account', ids);
  expect(current.get('outside')).toEqual(saved.get('outside'));
  expect(current.get('one')).toEqual({ ...saved.get('one'), lastVerifiedAt: expect.any(Number) });
  expect(await readDeviceMediaUploadQueue()).toEqual([queued]);
});

it('rechecks edits, role changes, additions and removals across mappings, hashing only new component versions', async () => {
  const paired = withCompanion('paired-video', 'video');
  const moved = withCompanion('paired-video', 'video');
  moved.components[1].uri = 'file:///moved.mov';
  moved.components[1].size = null;
  const edited = withCompanion('paired-video', 'video', 43);
  const raw = withCompanion('raw', 'raw');
  const original = photo({ id: 'one' });
  const pages = [paired, moved, edited, withCompanion('live-photo-video', 'video', 43), original, raw];
  for (const component of pages.flatMap((item) => item.components)) {
    bytesByUri.set(component.uri, new Uint8Array(component.size ?? 4));
  }
  const mappings = pages.slice(1).map((_, index) => albumMapping(String(index)));
  const { run, page, checkDeviceMedia } = scopedRunner([], mappings);
  for (const item of pages) {
    page.mockResolvedValueOnce({ items: [item], permission: { granted: true }, hasMore: false });
  }
  expect((await run()).completed).toBe(true);
  expect(checkDeviceMedia.mock.calls.map(([{ assets }]) => assets[0].components.map(({ role }) => role))).toEqual([
    ['main', 'paired-video'],
    ['main', 'paired-video'],
    ['main', 'paired-video'],
    ['main'],
    ['main', 'sidecar:dng'],
  ]);
  expect(readBytes.mock.calls).toEqual([[3], [4], [4], [4]]);
  const differentFormat = withCompanion('raw', 'raw');
  differentFormat.components[1].filename = 'one.nef';
  expect((await loadStatus(raw)).size).toBe(1);
  for (const item of [
    original,
    differentFormat,
    withCompanion('raw', 'raw', 44),
    withCompanion('paired-video', 'raw'),
  ]) {
    expect((await loadStatus(item)).size).toBe(0);
  }
  const resized = withCompanion('raw', 'raw');
  resized.components[1].size = null;
  bytesByUri.set(resized.components[1].uri, new Uint8Array(5));
  page.mockResolvedValueOnce({ items: [resized], permission: { granted: true }, hasMore: false });
  await run();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(6);
  expect(readBytes.mock.calls.slice(4)).toEqual([[5]]);
});

it('resolves lightweight companions before the cache accepts a verified result', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  await saveDeviceMediaStatusCache('server', 'account', [{ item: live, status: 'on-server' }]);
  const lightweight = {
    ...live,
    components: live.components.map((component) => ({
      ...component,
      platform: 'ios',
      size: null,
      detailsResolved: false,
    })),
  };
  const resolve = vi.spyOn(library, 'resolveDeviceMediaItemVersionDetails');
  onTestFinished(() => resolve.mockRestore());
  resolve
    .mockResolvedValueOnce(live)
    .mockResolvedValueOnce(withCompanion('live-photo-video', 'one:live-photo-video', 43))
    .mockResolvedValueOnce(lightweight);
  expect((await loadStatus(lightweight)).size).toBe(1);
  expect((await loadStatus(lightweight)).size).toBe(0);
  expect((await loadStatus(lightweight)).size).toBe(0);
});

it('does not reuse a status or hash with an unknown companion modification time', async () => {
  const item = withCompanion('raw', 'raw', null);
  for (const component of item.components) bytesByUri.set(component.uri, new Uint8Array(component.size));
  await saveDeviceMediaStatusCache('server', 'account', [{ item, status: 'on-server' }]);
  await hashDeviceMediaItem(item);
  const hashed = await hashDeviceMediaItem(item);
  expect(hashed.componentResults.map(({ result }) => result.status)).toEqual(['cached', 'hashed']);
  expect((await loadStatus(item)).size).toBe(0);
});

it('retains the ledger when scans are limited, incomplete, interrupted, resumed or missing an album', async () => {
  const outside = photo({ id: 'outside' });
  bytesByUri.set(outside.uri, Uint8Array.of(1, 2, 3));
  await hashDeviceMediaItem(outside);
  await saveDeviceMediaStatusCache('server', 'account', [{ item: outside, status: 'on-server' }]);
  const { run, page } = scopedRunner([], [{ sourceAlbumId: 'missing' }]);
  const limited = { items: [], permission: { granted: true, accessPrivileges: 'limited' } };
  page
    .mockResolvedValueOnce(limited)
    .mockResolvedValueOnce({ ...limited, hasMore: true, nextCursor: null })
    .mockResolvedValueOnce({ ...limited, error: 'enumeration-failed' });
  runAsync.mockClear();
  await run();
  await run();
  await run();
  await run({ shouldContinue: () => false });
  await run({ startScopeIndex: 1 });
  expect(runAsync).not.toHaveBeenCalled();
  expect((await readDeviceMediaHashes(['outside'])).size).toBe(1);
  expect((await readDeviceMediaStatuses('server', 'account', ['outside'])).size).toBe(1);
});

it('shares one SecureStore read across concurrent and subsequent installation ID lookups', async () => {
  storage.get.mockResolvedValue('installation');
  await expect(Promise.all([getDeviceMediaInstallationId(), getDeviceMediaInstallationId()])).resolves.toEqual([
    'installation',
    'installation',
  ]);
  await expect(getDeviceMediaInstallationId()).resolves.toBe('installation');
  expect(storage.get).toHaveBeenCalledTimes(1);
});

it.each(['start', 'chunk', 'finalize'])(
  'recovers a lost %s response with the same identity and no duplicate commit',
  async (stage) => {
    vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
    const [item] = galleryFixture(1);
    readInfo.mockReturnValue(42);
    const hashed = await hashDeviceMediaItem(item);
    let offset = 0;
    let commits = 0;
    let lost = false;
    const reply = (name, value) => {
      if (!lost && name === stage) {
        lost = true;
        return new Promise(() => {});
      }
      return Promise.resolve(value);
    };
    const committed = { outcome: 'committed', mediaId: 'matched', receiptId: 'receipt' };
    const gallery = {
      startDeviceMediaUpload: vi.fn(() =>
        reply(
          'start',
          commits
            ? committed
            : {
                outcome: 'upload',
                session: { id: 'session', components: [{ id: 'main', position: 0, bytesReceived: offset }] },
              }
        )
      ),
      uploadDeviceMediaChunk: vi.fn((_session, _id, from) => {
        expect(from).toBe(offset);
        offset = 3;
        return reply('chunk', { bytesReceived: offset });
      }),
      finalizeDeviceMediaUpload: vi.fn(() => {
        commits++;
        return reply('finalize', committed);
      }),
      cancelDeviceMediaUpload: vi.fn(),
    };
    const options = {
      baseline: startDeviceMediaBaseline(),
      client: { gallery },
      item,
      hashed,
      clientUploadId: 'fixed',
      installationId: 'install',
      collisionPolicy: 'skip',
    };
    const controller = new AbortController();
    const interrupted = expect(transferDeviceMediaItem({ ...options, signal: controller.signal })).rejects.toThrow(
      'sync.signIn'
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(lost).toBe(true);
    if (stage === 'chunk') controller.abort();
    else await vi.advanceTimersByTimeAsync(120_000);
    await interrupted;
    expect(options.baseline.windows()).toMatchObject([{ bytes: stage === 'finalize' ? 3 : 0 }]);
    expect(await transferDeviceMediaItem(options)).toMatchObject(committed);
    expect(options.baseline.windows()).toMatchObject([{ bytes: 3 }]);
    expect(gallery.cancelDeviceMediaUpload).not.toHaveBeenCalled();
    expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual(['fixed', 'fixed']);
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(commits).toBe(1);
  }
);

it('counts only newly confirmed bytes across fresh and partial starts, retries and duplicate replies', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const chunk = 4 * 1024 * 1024;
  const size = 82_801_209;
  for (const initial of [0, chunk]) {
    const probe = startDeviceMediaBaseline();
    const observe = (offset) => probe.observeOffset('video', offset, size);
    for (let offset = initial; offset <= 3 * chunk; offset += chunk) observe(offset);
    observe(3 * chunk);
    observe(2 * chunk);
    expect(probe.windows()).toMatchObject([{ bytes: 3 * chunk - initial }]);
    // Reconnect confirms the fourth chunk before transfer continues.
    observe(4 * chunk);
    observe(4 * chunk);
    expect(probe.windows()).toMatchObject([{ bytes: 4 * chunk - initial }]);
    observe(size);
    observe(size);
    expect(probe.windows()).toMatchObject([{ bytes: size - initial }]);
  }
});

it('splits local counters at five and thirty minutes, including waits across an interval', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const probe = startDeviceMediaBaseline();
  probe.committed(false);
  probe.observeOffset('main', 0, 100);
  probe.observeOffset('main', 30, 100);
  clock.mockReturnValue(299900);
  const checked = probe.time('check');
  clock.mockReturnValue(300025);
  checked();
  probe.committed(true);
  probe.observeOffset('main', 100, 100);
  probe.pause();
  clock.mockReturnValue(1800025);
  probe.resume();
  const transfer = probe.time('chunk');
  clock.mockReturnValue(1810125);
  probe.pause('osWaiting', 10000);
  transfer();
  probe.resume();
  expect(probe.windows()).toMatchObject([
    { minute: 0, items: 1, videos: 0, bytes: 30, check: 100, waiting: 0 },
    { minute: 5, items: 1, videos: 1, bytes: 70, check: 25, waiting: 1499975 },
    { minute: 30, items: 0, bytes: 0, retries: 2, waiting: 25, osWaiting: 10000, chunk: 100 },
  ]);
});

async function interruptedRun() {
  const [item, completed] = galleryFixture(2);
  readInfo.mockReturnValue(42);
  const { page } = scopedRunner([completed, item]);
  const files = new Map();
  const key = 'device-media-sync-profile-v1.json';
  const profile = () => JSON.parse(files.get(key));
  const setup = {
    ...createDefaultSyncProfile({ ...target, personalGroupId: 'group' }),
    enabled: true,
    pendingRequested: true,
  };
  // Only durable data survives. The last foreground response already committed
  // one photo. Its SQLite outcome is newer than the last runtime snapshot.
  const prior = { ...setup, activeRunId: 'foreground', pendingRequested: false, lastRunAt: Date.now() - 60000 };
  files.set(key, JSON.stringify(prior));
  files.set(
    'device-media-sync-runtime-v1.json',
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
  await cacheVerifiedDeviceMediaItems([
    { ...target, item: completed, mediaId: 'existing', receiptId: 'existing-receipt' },
  ]);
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
  for (const [name, exports] of Object.entries(modules)) onTestFinished(stubNativeModule(name, exports));
  const reconnect = vi.fn(async () => true);
  const album = {
    syncMembership: vi.fn(async () => ({ available: true, photoIds: [] })),
    addPhotos: vi.fn(),
  };
  let offset = 0;
  const gallery = {
    checkDeviceMedia: vi.fn(async ({ assets }) => response(assets, 'local-only')),
    startDeviceMediaUpload: vi.fn(async () => ({
      outcome: 'upload',
      session: { id: 'session', components: [{ id: 'main', position: 0, bytesReceived: offset }] },
    })),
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
  await import('../index.js');
  // A cold Android worker loads the app entry without importing a single route.
  expect(task).toBeTypeOf('function');
  const sync = await import('../src/providers/DeviceMediaSyncProvider');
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

it.each(['start', 'check', 'cache'])('recovers the 13th commit via %s before its progress write', async (path) => {
  const { page, prior, task, gallery, profile, files, key } = await interruptedRun();
  const items = galleryFixture(127);
  const lost = items[0];
  // interruptedRun already persisted the renamed upload at index 1.
  const saved = items.slice(2, 13);
  const existing = items.slice(26);
  items[25].type = items[25].components[0].type = 'video';
  const runId = prior.activeRunId;
  const progress = await openSyncProgress(prior, target.installationId, runId);
  await progress.record(saved.map((item) => ({ item, status: 'uploaded', result: 'uploaded' })));
  await cacheVerifiedDeviceMediaItems(
    [...saved, ...existing].map((item) => ({ ...target, item, mediaId: 'media-' + item.id }))
  );
  page.mockImplementation(async ({ cursor }) => ({
    items: cursor ? items.slice(100) : items.slice(0, 100),
    permission: fullPermission,
    hasMore: !cursor,
    nextCursor: cursor ? null : '100',
  }));
  gallery.uploadDeviceMediaChunk.mockResolvedValue({ bytesReceived: 3 });
  let committed;
  gallery.finalizeDeviceMediaUpload.mockImplementationOnce(async (_, { creationKey }) => {
    committed = { outcome: 'committed', mediaId: 'created', receiptId: 'new-receipt', creationKey };
    return committed;
  });
  const transfer = await transferDeviceMediaItem({
    client: { gallery },
    item: lost,
    runId,
    installationId: target.installationId,
    clientUploadId: syncUploadId(runId, prior.revision, 'library', lost),
    automatic: true,
  });
  // Stop before recording the result. Resume from only the profile, SQLite and server responses.
  if (path === 'cache') {
    const { mediaId, receiptId, creationKey } = transfer;
    await cacheVerifiedDeviceMediaItems([{ ...target, item: lost, mediaId, receiptId, creationKey }]);
  } else if (path === 'start') {
    await saveDeviceMediaStatusCache(target.serverId, target.accountId, [
      { ...target, item: lost, status: 'local-only' },
    ]);
    const start = gallery.startDeviceMediaUpload.getMockImplementation();
    gallery.startDeviceMediaUpload.mockImplementation(async (dto) =>
      dto.assetId === lost.platformAssetId ? committed : start(dto)
    );
  } else {
    gallery.checkDeviceMedia.mockImplementation(async ({ assets }) => ({
      results: assets.map((asset) =>
        asset.assetId === lost.platformAssetId
          ? { ...response([asset]).results[0], ...committed }
          : response([asset], 'local-only').results[0]
      ),
    }));
  }
  expect(await task()).toBe(true);
  expect(profile()).toMatchObject({
    lastRunAt: prior.lastRunAt,
    lastResult: { uploaded: 26, deduplicated: 101, collisionsKept: 1, attention: 0, pending: 0 },
  });
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  gallery.checkDeviceMedia.mockClear();
  expect(await task()).toBe(true);
  expect(profile().lastResult).toMatchObject({ uploaded: 0, deduplicated: 127, attention: 0 });
  expect(gallery.checkDeviceMedia).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledTimes(14);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledTimes(14);
});

it.each(['run', 'version'])(
  'counts a cached match from another %s as reused despite a pending attempt',
  async (kind) => {
    const { task, profile, gallery, item, prior } = await interruptedRun();
    const creationKey = syncCreationKey(
      kind === 'run' ? 'earlier' : prior.activeRunId,
      getDeviceMediaStatusVersion(kind === 'version' ? photo({ id: item.platformAssetId, modificationTime: 41 }) : item)
    );
    await cacheVerifiedDeviceMediaItems([{ ...target, item, mediaId: 'earlier-copy', creationKey }]);
    expect(await task()).toBe(true);
    expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0 });
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  }
);

it.each(['start', 'finalize'])('keeps an existing match found at %s reused despite pending work', async (stage) => {
  const { task, profile, gallery } = await interruptedRun();
  const match = {
    outcome: 'committed',
    mediaId: 'other-copy',
    receiptId: 'other-receipt',
    creationKey: stage === 'start' ? 'a'.repeat(64) : null,
  };
  if (stage === 'start') gallery.startDeviceMediaUpload.mockResolvedValueOnce(match);
  else {
    gallery.uploadDeviceMediaChunk.mockResolvedValueOnce({ bytesReceived: 3 });
    gallery.finalizeDeviceMediaUpload.mockResolvedValueOnce(match);
  }
  expect(await task()).toBe(true);
  expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0, collisionsKept: 1 });
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledTimes(stage === 'start' ? 0 : 1);
});

it('resumes a foreground chunk once and honors remote album edits in the scheduled task', async () => {
  const { item, page, files, key, profile, setup, prior, task, reconnect, gallery, album } = await interruptedRun();
  expect(await Promise.all([task(), task()])).toEqual([true, true]);
  expect(reconnect).toHaveBeenCalledOnce();
  const started = profile();
  expect(started.activeRunId).toBe(prior.activeRunId);
  expect(started.lastRunAt).toBe(prior.lastRunAt);
  await vi.advanceTimersByTimeAsync(500);
  expect(await task()).toBe(true);
  expect(profile()).toMatchObject({
    activeRunId: null,
    lastRunAt: started.lastRunAt,
    lastResult: { uploaded: 2, collisionsKept: 1, pending: 0 },
  });
  const ids = gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(syncUploadId(prior.activeRunId, prior.revision, 'library', item));
  expect(ids[0]).toBe(ids[1]);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk.mock.calls[0][4].automatic).toBe(true);
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();

  // A mapped-only upload is acknowledged in the commit write, then unlinked elsewhere.
  discoveryHistory(async (previous, album) => ({
    token: 'mapped',
    permission: fullPermission,
    count: album ? 1 : 0,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  const mapped = photo({ id: 'mapped' });
  bytesByUri.set(mapped.uri, new Uint8Array([3, 2, 1]));
  const mapping = albumMapping();
  page.mockImplementation(async ({ scope }) => ({
    items: scope === 'camera-roll' ? [] : [mapped],
    permission: { granted: true },
    hasMore: false,
  }));
  gallery.finalizeDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'mapped-media',
    receiptId: 'mapped-receipt',
    placement: 'placed',
  });
  files.set(key, JSON.stringify({ ...setup, mappings: [mapping] }));
  vi.clearAllMocks();
  expect(await task()).toBe(true);
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0].albumId).toBe(mapping.targetAlbumId);
  expect(album.syncMembership.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([[]]);
  expect(placementWrites()).toHaveLength(0);
  expect(profile().mappings[0].status).toBe('healthy');
  page.mockClear();
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  expect(await task()).toBe(true);
  expect(page).not.toHaveBeenCalled();
  expect(profile()).toMatchObject({
    mappings: [{ status: 'attention' }],
    lastResult: { deduplicated: 1, missingPlacements: 1, uploaded: 0 },
  });
  expect(album.syncMembership.mock.lastCall[1].photoIds).toEqual(['mapped-media']);
  expect(album.addPhotos).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
  expect((await readDeviceMediaStatuses('server', 'account', ['mapped'])).get('mapped')).toMatchObject({
    status: 'on-server',
    receiptId: 'mapped-receipt',
    placementMappingIds: [placementKey(mapping.id, mapping.targetAlbumId)],
  });

  // Even if a later content check needs a transfer, start must not restore the old link.
  await saveDeviceMediaStatusCache('server', 'account', [{ ...target, item: mapped, status: 'partially-backed-up' }]);
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'mapped-media',
    receiptId: 'mapped-receipt',
    placement: 'not-requested',
  });
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  expect(await task()).toBe(true);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.startDeviceMediaUpload.mock.lastCall[0].albumId).toBeUndefined();
  expect(album.addPhotos).not.toHaveBeenCalled();
  expect(profile().lastResult.missingPlacements).toBe(1);

  files.set(key, JSON.stringify(setup));
  reconnect.mockImplementationOnce(async () => {
    files.set(key, JSON.stringify({ ...setup, enabled: false, pendingRequested: false }));
    return true;
  });
  expect(await task()).toBe(false);
  expect(profile().enabled).toBe(false);
});

// Keep the real Sync route subscribed through the outage. Only replace host
// views and unrelated settings, so a navigation or remount cannot wake it.
async function syncRoute(view) {
  const Container = ({ children }) => children;
  const Text = ({ children }) => {
    const text = [children].flat().join('');
    if (text.startsWith('sync.progress.uploaded')) view.progress = text;
    if (text.startsWith('sync.status.')) view.status = text;
    if (['sync.completed', 'sync.issues', 'sync.canceled'].includes(text)) view.result = text;
    if (text === 'sync.queue.empty') view.emptyQueue = true;
    if (text === 'sync.notificationsOff') view.notificationsOff = true;
    return null;
  };
  vi.doMock('styled-components/native');
  vi.doMock('@repo/shared/native', async () => ({
    Button: () => null,
    EmptyState: ({ description }) => Text({ children: description }),
    Modal: Container,
    ModalButtons: Container,
    Switch: () => null,
    Text: { H3: Text, H2: Text, H1: Text, L: Text, M: Text, S: Text },
    ...(await import('./theme.mjs')),
    useModal: () => ({}),
  }));
  vi.doMock('@/components/base-layout', () => ({ BaseLayout: Container }));
  vi.doMock('@/components/UploadQueue', () => ({ UploadQueue: () => null }));
  for (const modal of ['Album', 'Settings'])
    vi.doMock('@/components/modals/DeviceMediaSync' + modal + '.modal', () => ({}));
  vi.doMock('@/hooks/useGroupList', () => ({ useGroupList: () => ({ groups: [] }) }));
  const queue = await import('../src/components/modals/DeviceMediaSyncQueue.modal');
  const Route = (await import('../src/app/(tabs)/sync.tsx')).default;
  return () => createElement(view.showQueue ? queue.DeviceMediaSyncQueueModal : Route);
}

async function mountInterruptedRun({ fresh = false, chargingOnly = false, enabled = true } = {}) {
  const fixture = await interruptedRun();
  const { item, prior, gallery, sync, connections, reconnect } = fixture;
  if (fresh) {
    fixture.files.set(
      fixture.key,
      JSON.stringify({ ...fixture.setup, chargingOnly, enabled, pendingRequested: enabled })
    );
    fixture.files.delete('device-media-sync-runtime-v1.json');
  }
  const { AppState } = await import('react-native');
  const { DeviceMediaUploadProvider, useDeviceMediaUpload } =
    await import('../src/providers/DeviceMediaUploadProvider');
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
    await act(async () =>
      root.render(
        createElement(
          DeviceMediaUploadProvider,
          null,
          createElement(sync.DeviceMediaSyncProvider, null, createElement(Read))
        )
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
  if (fresh) {
    server.client.status = 'logged_in';
    server.client.account = { id: target.accountId };
    connections.servers = [server];
    gallery.cancelDeviceMediaUpload = vi.fn(async () => {});
  }
  const reopen = async () => {
    await act(async () => root.render(null));
    view.status = view.progress = view.emptyQueue = view.result = undefined;
    await render();
  };
  return { ...fixture, view, server, render, reopen };
}

// Start both owners from the same interrupted profile and SQLite outcomes.
async function restoredBackup(owner) {
  if (owner === 'headless') {
    const fixture = await interruptedRun();
    return { ...fixture, start: fixture.task, restart: fixture.task };
  }
  const fixture = await mountInterruptedRun();
  const { connections, server, gallery } = fixture;
  server.client.status = 'logged_in';
  server.client.account = { id: target.accountId };
  connections.servers = [server];
  gallery.cancelDeviceMediaUpload = vi.fn(async () => {});
  return { ...fixture, start: fixture.render, restart: fixture.reopen };
}

for (const owner of ['foreground', 'headless']) {
  it(`${owner} waits with the durable counts before connecting on disallowed Wi-Fi`, async () => {
    const { start, setWifi, files, reconnect, page, prior, profile } = await restoredBackup(owner);
    setWifi(false, false);
    await start();
    expect(reconnect).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    expect(profile().activeRunId).toBe(prior.activeRunId);
    expect(JSON.parse(files.get('device-media-sync-runtime-v1.json'))).toMatchObject({
      status: 'waiting',
      startedAt: prior.lastRunAt,
      summary: { uploaded: 1, pending: 1 },
    });
  });

  it(`${owner} skips discovery when the run cannot be saved`, async () => {
    const { start, profile, writeDocument, page, gallery } = await restoredBackup(owner);
    const original = profile();
    writeDocument.mockReturnValueOnce(false);
    await start();
    expect(profile()).toEqual(original);
    expect(page).not.toHaveBeenCalled();
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  });

  it(`${owner} preserves the original start and counts after a missing chunk reply and restart`, async () => {
    const { start, restart, profile, prior, gallery, files } = await restoredBackup(owner);
    gallery.uploadDeviceMediaChunk.mockRejectedValueOnce(new TypeError('lost reply'));
    await start();
    expect(JSON.parse(files.get('device-media-sync-runtime-v1.json'))).toMatchObject({
      status: 'waiting',
      startedAt: prior.lastRunAt,
      summary: { uploaded: 1, pending: 1 },
    });
    gallery.startDeviceMediaUpload.mockResolvedValueOnce({
      outcome: 'upload',
      session: { id: 'session', components: [{ id: 'main', position: 0, bytesReceived: 3 }] },
    });
    await restart();
    expect(profile()).toMatchObject({
      activeRunId: null,
      lastRunAt: prior.lastRunAt,
      lastResult: { uploaded: 2, deduplicated: 0, pending: 0, collisionsKept: 1, attention: 0 },
    });
    const starts = gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId);
    expect(starts).toEqual([expect.any(String), starts[0]]);
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  });

  it.each(['cancel', 'expire'])(`${owner} respects a native %s during transfer`, async (action) => {
    const manual = {
      id: 'manual',
      batchId: 'manual-batch',
      serverId: 'other-server',
      accountId: 'other-account',
      deviceItem: photo({ id: 'manual-photo' }),
      status: 'suspended',
      sessionId: 'manual-session',
      checkpoint: { componentId: 'main', bytesReceived: 2 },
    };
    await writeDeviceMediaUploadQueue([manual], []);
    const { start, profile, prior, gallery, files } = await restoredBackup(owner);
    gallery.uploadDeviceMediaChunk.mockImplementationOnce(async () => {
      stopExecution(action === 'cancel');
      return { bytesReceived: 3 };
    });
    await start();
    const canceled = action === 'cancel';
    expect(profile()).toMatchObject({
      activeRunId: canceled ? null : prior.activeRunId,
      lastRunAt: prior.lastRunAt,
      lastResult: null,
    });
    expect(JSON.parse(files.get('device-media-sync-runtime-v1.json'))).toMatchObject({
      status: canceled ? 'canceled' : 'interrupted',
      summary: { uploaded: 1, pending: canceled ? 0 : 1, canceled: canceled ? 1 : 0 },
    });
    expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
    expect(await readDeviceMediaUploadQueue()).toContainEqual(expect.objectContaining(manual));
  });

  it(`${owner} cannot overwrite a profile changed during verification`, async () => {
    const { start, profile, prior, gallery, files, key } = await restoredBackup(owner);
    const changed = { ...prior, revision: prior.revision + 1, enabled: false, activeRunId: null };
    gallery.checkDeviceMedia.mockImplementationOnce(async ({ assets }) => {
      files.set(key, JSON.stringify(changed));
      return response(assets, 'local-only');
    });
    await start();
    expect(profile()).toEqual(changed);
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  });
}

const syncSettings = {
  serverId: target.serverId,
  accountId: target.accountId,
  personalGroupId: 'group',
  intervalMinutes: 360,
  wifiOnly: true,
  chargingOnly: false,
  collisionPolicy: 'rename',
};

async function mountDisabledSync() {
  const fixture = await mountInterruptedRun({ fresh: true, enabled: false });
  await fixture.render();
  return fixture;
}

it('refreshes Gallery on manual settlement without replaying restored or unchanged batches', async () => {
  const { view, server, gallery, item, completed, reopen, queryClient } = await mountDisabledSync();
  server.client.notifications = { upload: vi.fn(async () => {}) };
  const refreshes = () =>
    queryClient.invalidateQueries.mock.calls.filter(([{ queryKey }]) => queryKey[0] === 'gallery');
  const commit = Promise.withResolvers();
  gallery.startDeviceMediaUpload
    .mockResolvedValueOnce({ outcome: 'committed', mediaId: 'existing', receiptId: 'existing-receipt' })
    .mockReturnValueOnce(commit.promise);
  await act(async () => {
    view.uploads.startUploads([completed, item], { serverId: target.serverId });
  });
  await advance(5000);
  expect(view.uploads.manualItems[0].status).toBe('uploaded');
  expect(refreshes()).toHaveLength(0);
  commit.resolve({ outcome: 'committed', mediaId: 'new', receiptId: 'new-receipt' });
  await advance(20);
  expect(refreshes()).toEqual([[{ queryKey: ['gallery', target.serverId, target.accountId] }]]);
  await reopen();
  await advance(5000);
  expect(refreshes()).toHaveLength(1);
  await act(async () => view.state.setEnabled(true));
  await advance(20);
  expect(view.state.runtime.status).toBe('complete');
  expect(refreshes()).toHaveLength(1);
});

it('keeps an automatic batch local until the whole backup ends, including cancellation', async () => {
  const { item, page, render, view, queryClient } = await mountInterruptedRun({ fresh: true });
  const next = Promise.withResolvers();
  page.mockResolvedValueOnce({ items: [item], permission: fullPermission, hasMore: true, nextCursor: 'next' });
  page.mockReturnValueOnce(next.promise);
  await render();
  await advance(5000);
  expect(view.uploads.items[0].status).toBe('uploaded');
  expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  await act(async () => view.state.cancelRun());
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
  await act(async () => next.resolve({ items: [], permission: fullPermission, hasMore: false }));
  await advance(60_000);
  expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(3);
});

it('logs one phone upload summary, excluding automatic batches and settled rows restored on launch', async () => {
  const { view, server, gallery, item, completed, reopen } = await mountDisabledSync();
  const upload = vi.fn(async () => {});
  server.client.notifications = { upload };
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'existing',
    receiptId: 'existing-receipt',
    placement: 'not-in-target-album',
  });
  let batchId;
  await act(async () => {
    batchId = view.uploads.startUploads([completed, item], { serverId: target.serverId, albumId: 'private' });
  });
  await advance(10);
  expect(upload).toHaveBeenCalledExactlyOnceWith({
    batchId,
    source: 'phone',
    uploaded: 1,
    duplicates: 1,
    skipped: 0,
    canceled: 0,
    failed: 0,
    albumWarning: true,
  });
  await reopen();
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(upload).toHaveBeenCalledOnce();
});

it('starts backup without prompting for photos or notifications again', async () => {
  const { view, media, notifications, page, queryClient } = await mountDisabledSync();
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications).not.toHaveBeenCalled();
  expect(page).toHaveBeenCalled();
  expect(view.state.runtime.status).toBe('complete');
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
});

it('refreshes on resume after a headless run without invalidating Gallery on every app switch', async () => {
  const { view, files, key, profile, queryClient } = await mountDisabledSync();
  const { AppState } = await import('react-native');
  const listener = vi.spyOn(AppState, 'addEventListener');
  onTestFinished(() => listener.mockRestore());
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  const resume = listener.mock.lastCall[1];
  queryClient.invalidateQueries.mockClear();
  await act(async () => resume('active'));
  expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  files.set(key, JSON.stringify({ ...profile(), lastRunAt: Date.now() }));
  await act(async () => resume('active'));
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
});

it('waits after denial and resumes the same backup once on return from settings', async () => {
  const { view, media, gallery, page, profile } = await mountDisabledSync();
  const { AppState } = await import('react-native');
  const listener = vi.spyOn(AppState, 'addEventListener');
  onTestFinished(() => listener.mockRestore());
  const denied = { ...firstUse, status: 'denied' };
  page.mockResolvedValueOnce({ permission: denied, items: [], error: 'permission-denied' });
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(view.state.runtime).toMatchObject({ status: 'waiting', error: 'phone.permission.denied' });
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  const runId = profile().activeRunId;
  const resume = listener.mock.lastCall[1];
  await act(async () => {
    resume('active');
    resume('active');
  });
  await advance(2000);
  expect(view.state.runtime).toMatchObject({ status: 'complete', runId });
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it.each([
  { ...firstUse, status: 'denied' },
  { ...firstUse, status: 'denied', canAskAgain: false },
  { ...fullPermission, status: 'granted', accessPrivileges: 'limited' },
])('does not ask again when enabling backup with %o', async (permission) => {
  const { view, media, page } = await mountDisabledSync();
  page.mockResolvedValueOnce({ permission, items: [], hasMore: false });
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  if (permission.granted) {
    expect(view.state.runtime.summary).toMatchObject({ incompleteScopes: 1, attention: 1 });
  } else {
    expect(view.state.runtime).toMatchObject({ status: 'waiting', error: 'phone.permission.denied' });
  }
});

it('shows the Sync notice before setup and rechecks notifications on return from settings', async () => {
  const { AppState } = await import('react-native');
  const listener = vi.spyOn(AppState, 'addEventListener');
  onTestFinished(() => listener.mockRestore());
  const { view, notificationStatus, notifications, files, key, reopen, render } = await mountDisabledSync();
  expect(view.notificationsOff).toBeUndefined();
  files.delete(key);
  notificationStatus.mockResolvedValue({ status: 'denied' });
  await reopen();
  expect(view.notificationsOff).toBe(true);
  notificationStatus.mockResolvedValue({ status: 'granted' });
  await act(async () => {
    for (const [, resume] of listener.mock.calls) resume('active');
  });
  view.notificationsOff = false;
  await render();
  expect(view.notificationsOff).toBe(false);
  expect(notifications).not.toHaveBeenCalled();
});

it('waits without asking for permissions in a headless run', async () => {
  const { task, page, media, notifications, gallery } = await interruptedRun();
  page.mockResolvedValueOnce({ permission: firstUse, items: [], error: 'permission-denied' });
  expect(await task()).toBe(true);
  expect(page).toHaveBeenCalledOnce();
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
});

it('keeps a newly saved disabled profile idle and its queue empty across relaunch', async () => {
  const { files, key, view, render, reopen, page } = await mountInterruptedRun({ fresh: true });
  files.delete(key);
  await reopen();
  await act(async () => view.state.saveSettings(syncSettings));
  expect(view.state.profile).toMatchObject({ enabled: false, lastRunAt: null, lastResult: null });
  expect(view.status).toBe('sync.status.idle');
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  view.showQueue = true;
  await render();
  expect(view.emptyQueue).toBe(true);
  expect(view.progress).toBeUndefined();
  view.showQueue = false;
  // Older versions wrote an empty completion when disabling or switching destinations.
  files.set('device-media-sync-runtime-v1.json', JSON.stringify({ status: 'complete', runId: null }));
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  expect(page).not.toHaveBeenCalled();
});

it('returns to idle if disabled while waiting for the first run to start', async () => {
  const { view, setWifi, render, reopen, page } = await mountInterruptedRun({ fresh: true });
  setWifi(false, false);
  await render();
  expect(view.status).toBe('sync.status.waiting');
  await act(async () => view.state.setEnabled(false));
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  expect(page).not.toHaveBeenCalled();
});

it('clears the previous account’s completion when saving a new destination', async () => {
  const { view, render, reopen } = await mountInterruptedRun({ fresh: true });
  await render();
  expect(view.status).toBe('sync.status.complete');
  await act(async () => view.state.setEnabled(false));
  await act(async () => view.state.saveSettings({ ...syncSettings, accountId: 'other' }));
  expect(view.status).toBe('sync.status.idle');
  await reopen();
  expect(view.state.profile).toMatchObject({ accountId: 'other', lastRunAt: null, lastResult: null });
  expect(view.state.runtime.runId).toBeNull();
  expect(view.status).toBe('sync.status.idle');
});

it.each(['complete', 'failed', 'canceled'])('preserves a %s run across disable and relaunch', async (status) => {
  const { view, page, render, reopen } = await mountInterruptedRun({ fresh: true });
  if (status === 'failed') page.mockRejectedValueOnce(new Error('scan failed'));
  if (status === 'canceled') page.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(view.state.profile.lastRunAt).toBeTruthy();
  if (status === 'canceled') await act(async () => view.state.cancelRun());
  expect(view.status).toBe('sync.status.' + status);
  view.showQueue = true;
  await reopen();
  expect(view.result).toBe({ complete: 'sync.completed', failed: 'sync.issues', canceled: 'sync.canceled' }[status]);
  expect(view.progress).toBeUndefined();
  view.showQueue = false;
  await render();
  await act(async () => view.state.setEnabled(false));
  expect(view.status).toBe('sync.status.' + status);
  await reopen();
  expect(view.status).toBe('sync.status.' + status);
  expect(page).toHaveBeenCalledOnce();
});

it('includes a chunk confirmed only on Wi-Fi return in the same foreground measurement', async () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const { gallery, view, render, setWifi } = await mountInterruptedRun({ fresh: true });
  const delayed = Promise.withResolvers();
  gallery.uploadDeviceMediaChunk.mockReturnValueOnce(delayed.promise);
  await render();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await act(async () => setWifi(false));
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'upload',
    session: { id: 'session', components: [{ id: 'main', position: 0, bytesReceived: 3 }] },
  });
  setWifi(true);
  await advance(200);
  await act(async () => delayed.resolve({ bytesReceived: 3 }));
  expect(view.state.runtime.status).toBe('complete');
  expect(view.state.baseline.windows).toMatchObject([{ bytes: 3, retries: 1 }]);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it('resumes the mounted Sync queue when Wi-Fi comes back before the server', async () => {
  const { gallery, view, profile, render, setWifi, page, completed, item } = await mountInterruptedRun({ fresh: true });
  const stalled = Promise.withResolvers();
  const unavailable = Promise.withResolvers();
  const finalize = Promise.withResolvers();
  let acknowledgedAt;
  gallery.uploadDeviceMediaChunk.mockReturnValueOnce(stalled.promise).mockImplementationOnce(async () => {
    acknowledgedAt = Date.now();
    return { bytesReceived: 3 };
  });
  gallery.finalizeDeviceMediaUpload.mockReturnValueOnce(finalize.promise);
  await render();
  const original = profile();
  expect(view.progress).toContain('pending=1');
  expect(view.progress).toContain('activity.uploading');
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await act(async () => setWifi(false));
  expect(view.status).toBe('sync.status.waiting');
  expect(view.uploads.items[0].status).toBe('suspended');
  expect(gallery.uploadDeviceMediaChunk.mock.calls[0][4].signal.aborted).toBe(true);
  await advance(35000);
  const reconnectedAt = Date.now();
  gallery.startDeviceMediaUpload.mockReturnValueOnce(unavailable.promise);
  setWifi(true);
  setWifi(false);
  setWifi(true);
  await advance(200);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(view.progress).toContain('uploaded=0');
  expect(view.status).toBe('sync.status.retrying');
  await act(async () => unavailable.reject(new TypeError('offline')));
  await advance(999);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await advance(1);
  expect(acknowledgedAt - reconnectedAt).toBe(1200);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledTimes(2);
  expect(view.uploads.items[0].checkpoint.bytesReceived).toBe(3);
  expect(view.status).toBe('sync.status.running');
  expect(view.progress).toContain('uploaded=0');
  expect(profile()).toMatchObject({ activeRunId: original.activeRunId, lastRunAt: original.lastRunAt });
  const scan = Promise.withResolvers();
  page.mockReturnValueOnce(scan.promise);
  await act(async () => finalize.resolve({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' }));
  expect(view.progress).toContain('uploaded=1');
  expect(view.progress).toContain('deduplicated=1');
  expect(view.progress).toContain('activity.scanning');
  await act(async () => scan.resolve({ items: [completed, item], permission: { granted: true }, hasMore: false }));
  await act(async () => stalled.resolve({ bytesReceived: 3 }));
  expect(view.status).toBe('sync.status.complete');
  expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0 });
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(3);
  expect(new Set(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).size).toBe(1);
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ status: 'uploaded', receiptId: 'receipt' }]);
});

async function suspendUpload() {
  const fixture = await mountInterruptedRun({ fresh: true });
  fixture.gallery.uploadDeviceMediaChunk.mockReturnValueOnce(new Promise(() => {}));
  await fixture.render();
  await act(async () => fixture.setWifi(false));
  return fixture;
}

it('bounds a stalled start and ignores unrelated connection updates during backoff', async () => {
  const { gallery, setWifi, render, view, connections } = await suspendUpload();
  gallery.startDeviceMediaUpload
    .mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(new TypeError('offline'));
  setWifi(true);
  await advance(30200);
  expect(gallery.startDeviceMediaUpload.mock.calls[1][1].aborted).toBe(true);
  expect(view.status).toBe('sync.status.waiting');
  await advance(1000);
  connections.servers = [...connections.servers];
  await render();
  await advance(1989);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(4);
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(view.status).toBe('sync.status.complete');
});

it('rechecks after Wi-Fi loss during verification only when charging also resumes', async () => {
  const { gallery, setWifi, setCharging, render, view } = await mountInterruptedRun({
    fresh: true,
    chargingOnly: true,
  });
  gallery.checkDeviceMedia.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(view.progress).toContain('activity.checking');
  await act(async () => {
    setWifi(false);
    setCharging(false);
    setWifi(true);
  });
  await advance(2000);
  expect(view.status).toBe('sync.status.waiting');
  expect(gallery.checkDeviceMedia.mock.calls[0][1].aborted).toBe(true);
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  setCharging(true);
  await advance(200);
  expect(view.status).toBe('sync.status.complete');
  expect(gallery.checkDeviceMedia).toHaveBeenCalledTimes(2);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it('samples a missed Wi-Fi return and reconciles a lost finalize reply without repeating the mutation', async () => {
  const { gallery, view, render, setWifi, queryClient } = await mountInterruptedRun({ fresh: true });
  gallery.finalizeDeviceMediaUpload.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(view.uploads.items[0].checkpoint.bytesReceived).toBe(3);
  await act(async () => setWifi(false));
  await advance(2000);
  expect(view.status).toBe('sync.status.waiting');
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({ outcome: 'committed', mediaId: 'media', receiptId: 'found' });
  setWifi(true, false);
  await advance(28000);
  expect(view.status).toBe('sync.status.complete');
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ status: 'uploaded', receiptId: 'found' }]);
});

it.each(['in-server-trash', 'deleted-on-server'])('honors %s when a suspended item reconnects', async (status) => {
  const { gallery, profile, setWifi, item } = await suspendUpload();
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'blocked',
    errorKey: 'api.deviceMediaBackupAgainRequired',
  });
  gallery.checkDeviceMedia.mockImplementation(async ({ assets }) => response(assets, status));
  setWifi(true);
  await advance(200);
  expect(profile().lastResult).toMatchObject({ excluded: 1, pending: 0, uploaded: 0 });
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.startDeviceMediaUpload.mock.lastCall[0].allowDeletionOverride).toBeFalsy();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
  expect(bytesByUri.get(item.uri)).toEqual(new Uint8Array([0, 0, 0]));
});

it.each(['cancel', 'disable', 'switch account'])(
  'keeps suspended work stopped on reconnect after %s',
  async (action) => {
    const { gallery, render, view, setWifi, server, connections } = await suspendUpload();
    if (action === 'cancel') await act(async () => view.state.cancelRun());
    if (action === 'disable') await act(async () => view.state.setEnabled(false));
    if (action !== 'switch account') expect(view.status).toBe('sync.status.canceled');
    if (action === 'switch account') {
      server.client.account = { id: 'other' };
      connections.servers = [server];
      await render();
    }
    setWifi(true);
    await advance(60000);
    expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
  }
);

it('reopens the foreground providers and commits the suspended upload after queue and account restoration', async () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const { item, completed, page, profile, prior, gallery, connections, view, server, render } =
    await mountInterruptedRun();
  expect(view.state.runtime).toMatchObject({
    status: 'interrupted',
    runId: prior.activeRunId,
    startedAt: prior.lastRunAt,
  });
  discoveryHistory(async (previous) => ({
    token: 'restored',
    permission: fullPermission,
    count: 2,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  // React Native's Promise fallback calls the finally handler even if the
  // optional foreground timing probe did not survive process loss.
  const requireNative = createRequire(require.resolve('react-native/package.json'));
  const NativePromise = requireNative('promise/setimmediate/es6-extensions');
  requireNative('promise/setimmediate/finally');
  page.mockImplementationOnce(() =>
    NativePromise.resolve({
      items: [completed, item],
      permission: { granted: true },
      hasMore: false,
    })
  );
  server.client.status = 'logged_in';
  server.client.account = { id: 'other' };
  connections.servers = [server];
  await render();
  expect(page).not.toHaveBeenCalled();
  expect(view.state.runtime).toMatchObject({ status: 'waiting', summary: { uploaded: 1, pending: 1 } });
  server.client.account = { id: target.accountId };
  connections.servers = [server];
  await render();
  expect(view.state.runtime).toMatchObject({ status: 'complete', error: null, startedAt: prior.lastRunAt });
  expect(view.state.baseline).toBeUndefined();
  expect(profile()).toMatchObject({ activeRunId: null, lastResult: { uploaded: 2, collisionsKept: 1, pending: 0 } });
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual(['saved-upload']);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ id: 'saved', status: 'uploaded', receiptId: 'receipt' }]);
  expect(db.prepare('SELECT token FROM sync_discovery').get()?.token).toBe('restored');
});

it('retries a failed launch connection, waits for access and reconciles a lost commit response on the same run', async () => {
  const { page, profile, prior, gallery, connections, view, server, render, reconnect } = await mountInterruptedRun();
  server.client.status = 'error';
  reconnect.mockResolvedValueOnce(false);
  await render();
  expect(reconnect).toHaveBeenCalledOnce();
  expect(page).not.toHaveBeenCalled();
  expect(view.state.runtime.status).toBe('waiting');
  server.client.status = 'logged_in';
  server.client.account = { id: target.accountId };
  connections.servers = [server];
  page.mockResolvedValueOnce({ items: [], permission: { granted: false }, error: 'permission-denied' });
  await render();
  expect(view.state.runtime).toMatchObject({
    status: 'waiting',
    error: 'phone.permission.denied',
    mappingIndex: 0,
  });
  expect(profile().activeRunId).toBe(prior.activeRunId);
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();

  // The server already has every byte, but the queue missed the last checkpoint.
  gallery.startDeviceMediaUpload
    .mockResolvedValueOnce({
      outcome: 'upload',
      session: { id: 'session', components: [{ id: 'main', position: 0, bytesReceived: 3 }] },
    })
    .mockImplementationOnce(async () => ({
      outcome: 'committed',
      mediaId: 'existing-commit',
      receiptId: 'confirmed',
      creationKey: gallery.finalizeDeviceMediaUpload.mock.calls[0][1].creationKey,
    }));
  gallery.finalizeDeviceMediaUpload.mockRejectedValueOnce(new TypeError('response lost'));
  await advance(2000);
  expect(view.state.runtime).toMatchObject({ status: 'waiting', error: null, startedAt: prior.lastRunAt });
  expect(profile().activeRunId).toBe(prior.activeRunId);
  await advance(4000);
  expect(view.state.runtime).toMatchObject({ status: 'complete', error: null, startedAt: prior.lastRunAt });
  expect(profile().lastResult).toMatchObject({ uploaded: 2, collisionsKept: 1, deduplicated: 0, pending: 0 });
  expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual([
    'saved-upload',
    'saved-upload',
  ]);
  expect(gallery.uploadDeviceMediaChunk).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([
    { status: 'uploaded', result: 'uploaded', receiptId: 'confirmed' },
  ]);
});

it.each(['complete', 'canceled', 'disabled'])(
  'does not restart a run already %s during restoration',
  async (status) => {
    const { files, key, prior, page, gallery, connections, server, render, view } = await mountInterruptedRun();
    // Another owner ended this run while the foreground was restoring its connection.
    files.set(
      key,
      JSON.stringify({ ...prior, enabled: status !== 'disabled', activeRunId: null, nextRunAt: Date.now() + 60000 })
    );
    files.set(
      'device-media-sync-runtime-v1.json',
      JSON.stringify({
        runId: prior.activeRunId,
        status: status === 'disabled' ? 'complete' : status,
      })
    );
    server.client.status = 'logged_in';
    server.client.account = { id: target.accountId };
    connections.servers = [server];
    await render();
    await advance(5000);
    expect(view.state.profile.activeRunId).toBeNull();
    expect(page).not.toHaveBeenCalled();
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  }
);
