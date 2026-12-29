import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeEach, onTestFinished, vi } from 'vitest';
import { photo } from './device-media';
import { expoDatabase, stubNativeModule } from './native-module.mjs';
import { readDeviceMediaStatuses, readDeviceMediaUploadQueue } from '@/lib/device-media-store';
import { loadRoutineDeviceMediaStatusCache, saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';

// Import this fixture before app modules so they see the Expo mocks.
const { platform, bytesByUri, readBytes, readInfo, openDatabase, storage } = vi.hoisted(() => ({
  platform: { OS: 'android', isTV: false },
  bytesByUri: new Map(),
  readBytes: vi.fn(),
  readInfo: vi.fn(),
  openDatabase: vi.fn(),
  storage: { get: vi.fn(), set: vi.fn() },
}));
export { platform, bytesByUri, readBytes, readInfo, openDatabase, storage };

vi.mock('react-native', () => ({
  Platform: platform,
  AppState: { currentState: 'background', addEventListener: () => ({ remove: vi.fn() }) },
}));

vi.mock('@/lib/device-media-sqlite', () => ({ openDeviceMediaDatabase: openDatabase }));
vi.mock('@/utils/storage', () => ({ storage }));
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

export const nativeHash = vi.fn();
export const cancel = vi.fn();
export const contentSize = vi.fn();
export const cameraRollMembers = vi.fn();
export let stopExecution;

// Each suite has a real SQLite database. A second connection can inspect committed writes.
const directory = mkdtempSync(join(tmpdir(), 'stowfinch-ledger-'));
export const path = join(directory, 'ledger.db');
export const db = new DatabaseSync(path);
const database = expoDatabase(db);
export const runAsync = vi.spyOn(database, 'runAsync');
export const getAllAsync = vi.spyOn(database, 'getAllAsync');
export const readsOf = (table) => getAllAsync.mock.calls.filter(([sql]) => sql.includes('FROM ' + table));
openDatabase.mockResolvedValue(database);

afterAll(() => {
  db.close();
  unlinkSync(path);
  rmdirSync(directory);
});

beforeEach(async () => {
  onTestFinished(() => vi.unstubAllEnvs());
  stopExecution = undefined;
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
      if (name !== 'StowfinchMediaHash') throw new Error('Unexpected native module');
      return { hash: nativeHash, cancel, contentSize };
    },
  });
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

export const target = { serverId: 'server', accountId: 'account', installationId: 'installation' };

export const storedStatuses = (ids, accountId = target.accountId) =>
  readDeviceMediaStatuses(target.serverId, accountId, ids);
export const cacheVerified = (records, accountId = target.accountId) =>
  saveDeviceMediaStatusCache(
    { ...target, accountId },
    records.map((record) => ({ ...record, status: 'on-server' }))
  );

export const loadStatus = (item, overrides) => loadRoutineDeviceMediaStatusCache({ ...target, ...overrides }, [item]);

export function galleryFixture(count) {
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  return localPhotos(count);
}

export function localPhotos(count) {
  return Array.from({ length: count }, (_, index) => {
    const item = photo({ id: String(index) });
    bytesByUri.set(item.uri, new Uint8Array([0, 0, index]));
    return item;
  });
}

export function withCompanion(role, id, modificationTime = 42) {
  const item = photo({ id: 'one' });
  const companion = photo({ id, modificationTime, size: 4 }).components[0];
  companion.role = role;
  companion.filename = role === 'raw' ? 'one.dng' : 'one.mov';
  item.components.push(companion);
  return item;
}
