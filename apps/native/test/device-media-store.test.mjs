import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { hashDeviceMediaItem } from '../src/lib/device-media-library';
import { writeDeviceMediaChunk } from '../src/lib/device-media-upload';
import {
  pruneDeviceMediaLedger,
  readDeviceMediaHashes,
  readDeviceMediaUploadQueue,
  writeDeviceMediaUploadQueue,
  writeDeviceMediaPlacements,
} from '../src/lib/device-media-store';
import {
  loadDeviceMediaPlacedVersions,
  loadDeviceMediaStatusCache,
  loadRoutineDeviceMediaStatusCache,
  saveDeviceMediaStatusCache,
} from '../src/utils/device-media-status-cache';
import { getDeviceMediaInstallationId } from '../src/utils/device-media-identity';

const { platform, bytesByUri, readBytes, openDatabase, storage } = vi.hoisted(() => ({
  platform: { OS: 'android', isTV: false },
  bytesByUri: new Map(),
  readBytes: vi.fn(),
  openDatabase: vi.fn(),
  storage: { get: vi.fn(), set: vi.fn() },
}));
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('../src/lib/device-media-sqlite', () => ({ openDeviceMediaDatabase: openDatabase }));
vi.mock('../src/utils/storage', () => ({ storage }));
vi.mock('expo-file-system', () => ({
  Directory: class {},
  Paths: {},
  FileMode: {},
  File: class {
    constructor(uri) {
      this.bytes = bytesByUri.get(uri);
    }
    get exists() {
      return Boolean(this.bytes);
    }
    info() {
      return { exists: this.exists, size: this.bytes?.length };
    }
    open() {
      return {
        size: this.bytes.length,
        readBytes: (length) => {
          readBytes();
          return this.bytes.slice(0, length);
        },
        close() {},
      };
    }
  },
}));

const directory = mkdtempSync(join(tmpdir(), 'spacesilo-ledger-'));
const path = join(directory, 'ledger.db');
const db = new DatabaseSync(path);
openDatabase.mockResolvedValue({
  execAsync: async (sql) => db.exec(sql),
  getAllAsync: async (sql, ...params) => db.prepare(sql).all(...params),
  runAsync: async (sql, ...params) => db.prepare(sql).run(...params),
  closeAsync: async () => db.close(),
});
afterAll(() => {
  db.close();
  unlinkSync(path);
  rmdirSync(directory);
});

const photo = ({ uri = 'file:///photo.jpg', size = 3, modificationTime = 42 } = {}) => {
  const asset = {
    platformAssetId: 'photo',
    platform: 'android',
    uri,
    size,
    modificationTime,
    filename: 'photo.jpg',
    type: 'photo',
    creationTime: 1,
    sourceAlbums: [],
    availability: 'available',
  };
  return { ...asset, id: 'media:android:photo', components: [{ ...asset, identity: 'android:photo', role: 'main' }] };
};

beforeEach(async () => {
  platform.OS = 'android';
  platform.isTV = false;
  readBytes.mockClear();
  bytesByUri.clear();
  await readDeviceMediaUploadQueue();
  db.exec('DELETE FROM hashes; DELETE FROM statuses; DELETE FROM upload_queue;');
});

it('never opens native SQLite on web or TV', async () => {
  openDatabase.mockClear();
  platform.OS = 'web';
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
  platform.OS = 'android';
  platform.isTV = true;
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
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

it('uses a single local file directly instead of creating a temporary upload chunk', () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  const chunk = writeDeviceMediaChunk(
    item.components[0],
    0,
    item.components[0].size,
    'device-upload-chunks',
    'upload',
    'unavailable'
  );

  expect(chunk.temporary).toBe(false);
  expect(chunk.file.exists).toBe(true);
  expect(readBytes).not.toHaveBeenCalled();
});

it('isolates accounts, merges acknowledgements, and invalidates verified status on size or timestamp changes', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  bytesByUri.set('file:///new.jpg', Uint8Array.of(1, 2, 3));
  const result = { item, status: 'on-server', mediaId: 'media', receiptId: 'receipt' };
  await saveDeviceMediaStatusCache('server', 'account', [
    { ...result, placedAlbumIds: ['a'], placementMappingIds: ['m-a'] },
  ]);
  await saveDeviceMediaStatusCache('server', 'account', [
    { ...result, placedAlbumIds: ['b'], placementMappingIds: ['m-b'] },
  ]);
  await writeDeviceMediaPlacements('server', 'account', [
    {
      assetId: item.platformAssetId,
      placedAlbumIds: ['c'],
      placementMappingIds: ['m-c'],
    },
  ]);
  const load = (asset, server = 'server', account = 'account') => loadDeviceMediaStatusCache(server, account, [asset]);
  expect((await load(photo({ uri: 'file:///new.jpg' }))).get(item.id)).toMatchObject({
    status: 'on-server',
    mediaId: 'media',
    receiptId: 'receipt',
    placedAlbumIds: ['a', 'b', 'c'],
    placementMappingIds: ['m-a', 'm-b', 'm-c'],
    lastVerifiedAt: expect.any(Number),
  });
  expect((await load(item, 'another-server')).size).toBe(0);
  expect((await load(item, 'server', 'another-account')).size).toBe(0);
  expect((await loadDeviceMediaPlacedVersions('server', 'account', 'm-a', [item])).has(item.id)).toBe(true);
  expect((await loadDeviceMediaPlacedVersions('server', 'account', 'new-mapping', [item])).size).toBe(0);
  expect((await load(photo({ modificationTime: 50 }))).size).toBe(0);
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3, 4));
  expect((await load(item)).size).toBe(0);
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

  await expect(loadRoutineDeviceMediaStatusCache('server', 'account', [lightweight])).resolves.toHaveProperty(
    'size',
    1
  );
});

it('prunes missing asset observations, but not records written after scanning started', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  await hashDeviceMediaItem(item);
  await saveDeviceMediaStatusCache('server', 'account', [{ item, status: 'unknown' }]);
  await pruneDeviceMediaLedger([], 0);
  expect((await readDeviceMediaHashes(['photo'])).size).toBe(1);
  await pruneDeviceMediaLedger(['photo'], Date.now() + 1);
  expect((await loadDeviceMediaStatusCache('server', 'account', [item])).size).toBe(1);
  await pruneDeviceMediaLedger([], Date.now() + 1);
  expect((await readDeviceMediaHashes(['photo'])).size).toBe(0);
  expect((await loadDeviceMediaStatusCache('server', 'account', [item])).size).toBe(0);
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
