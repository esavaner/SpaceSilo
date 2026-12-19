import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, Module } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onTestFinished } from 'vitest';

export const Platform = { OS: 'android', isTV: false };
export const Paths = {};
export const FileMode = { ReadOnly: 'r' };
const sources = new Map();

export function readFixture() {
  const root = process.env.DEVICE_MEDIA_BENCHMARK_DIR || join(homedir(), 'Documents', 'sample_photos');
  const mode = process.env.DEVICE_MEDIA_BENCHMARK_MODE || 'photos';
  const limit = Number(process.env.DEVICE_MEDIA_BENCHMARK_LIMIT ?? Number.MAX_SAFE_INTEGER);
  if (!['photos', 'videos', 'all', 'heic'].includes(mode) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('Use photos, videos, all or heic and a positive integer limit.');
  }
  let files;
  try {
    files = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && (mode === 'heic' ? /\.heic$/i : /\.(jpe?g|mp4)$/i).test(entry.name))
      .map(({ name }) => {
        const path = join(root, name);
        const { size, mtimeMs } = statSync(path);
        return { path, size, date: Math.trunc(mtimeMs), video: /\.mp4$/i.test(name) };
      })
      .filter(({ video }) => mode === 'all' || video === (mode === 'videos'))
      .sort((a, b) => b.date - a.date || a.path.localeCompare(b.path))
      .slice(0, limit);
  } catch {
    throw new Error('Cannot read the fixture. Check DEVICE_MEDIA_BENCHMARK_DIR.');
  }
  if (!files.length) throw new Error('No matching files in the fixture.');
  return files.map(({ path, date, video, size }, index) => {
    const id = String(index + 1);
    const filename = 'sample-' + id + (video ? '.mp4' : mode === 'heic' ? '.heic' : '.jpg');
    const uri = 'file:///storage/emulated/0/DCIM/Camera/' + filename;
    sources.set(uri, path);
    return {
      size,
      asset: { id, uri, filename, mediaType: video ? 'video' : 'photo', creationTime: date, modificationTime: date },
    };
  });
}

// Only the generated cache directory is writable. Camera URIs resolve to read-only sources.
export class Directory {
  constructor(root, ...parts) {
    this.path = join(root, ...parts);
  }
  create() {
    mkdirSync(this.path, { recursive: true });
  }
}

export class File {
  constructor(source, name) {
    this.temporary = source instanceof Directory;
    this.path = this.temporary ? join(source.path, name) : sources.get(source);
  }
  get exists() {
    return existsSync(this.path);
  }
  info() {
    const { size, mtimeMs } = statSync(this.path);
    return { exists: this.exists, size, modificationTime: Math.trunc(mtimeMs) };
  }
  open() {
    const fd = openSync(this.path, 'r');
    return {
      offset: 0,
      readBytesSync(length) {
        const bytes = Buffer.allocUnsafe(length);
        const count = readSync(fd, bytes, 0, length, this.offset);
        this.offset += count;
        return bytes.subarray(0, count);
      },
      close: () => closeSync(fd),
    };
  }
  writeSync(bytes) {
    if (!this.temporary) throw new Error('Read-only fixture');
    writeFileSync(this.path, bytes);
  }
  delete() {
    if (!this.temporary) throw new Error('Read-only fixture');
    unlinkSync(this.path);
  }
}

const nativeRequire = createRequire(new URL('../../native/package.json', import.meta.url));

// Keep SPA-136's 1 MiB Noble workload comparable on Node. No mobile bridge runs here.
const { sha256 } = nativeRequire('@noble/hashes/sha2.js');
const { bytesToHex } = nativeRequire('@noble/hashes/utils.js');
async function hash(_id, uri, size) {
  const file = new File(uri).open();
  const digest = sha256.create();
  try {
    while (file.offset < size) {
      const bytes = file.readBytesSync(Math.min(1024 * 1024, size - file.offset));
      if (!bytes.length) throw new Error('Unexpected end of fixture');
      digest.update(bytes);
    }
    return bytesToHex(digest.digest());
  } finally {
    file.close();
    digest.destroy();
  }
}

function stubModule(name, exports) {
  const path = nativeRequire.resolve(name);
  const original = nativeRequire.cache[path];
  nativeRequire.cache[path] = Object.assign(new Module(path), { loaded: true, exports });
  onTestFinished(() => {
    if (original) nativeRequire.cache[path] = original;
    else delete nativeRequire.cache[path];
  });
}

export function mountDevice(dir, assets) {
  Paths.document = Paths.cache = join(dir, 'device');
  const db = new DatabaseSync(join(dir, 'ledger.db'));
  onTestFinished(() => {
    db.close();
    sources.clear();
  });
  stubModule('expo', {
    requireOptionalNativeModule(name) {
      if (name !== 'SpaceSiloMediaSync') return null;
      return {
        async cameraRollMembers(ids) {
          return ids.map((id) => {
            const asset = assets[Number(id) - 1];
            const stats = statSync(sources.get(asset.uri), { bigint: true });
            return { ...asset, size: Number(stats.size), changeVersion: String(stats.ctimeNs) };
          });
        },
      };
    },
    requireNativeModule(name) {
      if (name !== 'SpaceSiloMediaHash') throw new Error('Unexpected benchmark module');
      return { hash };
    },
  });
  stubModule('expo-sqlite', {
    openDatabaseAsync: async () => ({
      execAsync: async (sql) => db.exec(sql),
      getAllAsync: async (sql, ...args) => db.prepare(sql).all(...args),
      runAsync: async (sql, ...args) => db.prepare(sql).run(...args),
      closeAsync: async () => db.close(),
    }),
  });
  stubModule('expo-media-library/legacy', {
    MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
    SortBy: { creationTime: 'creationTime' },
    getPermissionsAsync: async () => ({ status: 'granted', accessPrivileges: 'all', granted: true }),
    getAlbumAsync: async () => ({ id: 'camera' }),
    getAssetsAsync: async ({ first, after }) => {
      const start = Number(after ?? 0);
      const end = start + first;
      return { assets: assets.slice(start, end), hasNextPage: end < assets.length, endCursor: String(end) };
    },
  });
}
