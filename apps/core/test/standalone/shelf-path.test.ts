import { BadRequestException } from '@nestjs/common';
import fs, { mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkStorageRoots, FileScope } from '../../src/common/file-scope';
import { validateEnvironment } from '../../src/common/env.validation';
import { storageFixture } from '../fixtures/storage';
import {
  fileUri,
  resolveStorageShelfPath,
  resolveStorageShelfPathAsync,
  resolveStorageNamespacePath,
} from '../../src/common/shelf-path';

let fixture: ReturnType<typeof storageFixture>;

beforeAll(() => {
  fixture = storageFixture();
  const filesRoot = fixture.files;
  const shelfRoot = path.join(filesRoot, 'shelf');
  const safeDir = path.join(shelfRoot, 'safe');
  const otherShelf = path.join(filesRoot, 'shelf-other');
  const storageShelf = path.join(fixture.storage, 'shelf');
  mkdirSync(safeDir, { recursive: true });
  mkdirSync(otherShelf);
  mkdirSync(storageShelf, { recursive: true });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(safeDir, path.join(shelfRoot, 'inside-link'), linkType);
  symlinkSync(otherShelf, path.join(shelfRoot, 'outside-link'), linkType);
  symlinkSync(otherShelf, path.join(filesRoot, 'linked-shelf'), linkType);
  symlinkSync(otherShelf, path.join(storageShelf, 'outside-link'), linkType);
});

afterAll(() => fixture?.remove());

describe('validateEnvironment', () => {
  const base = { DATABASE_URL: 'unused', FILES_PATH: 'f', STORAGE_PATH: 's', APPDATA_PATH: 'a' };

  it('rejects a missing or short secret', () => {
    expect(() => validateEnvironment(base)).toThrow(/JWT_SECRET/);
    expect(() => validateEnvironment({ ...base, JWT_SECRET: '123' })).toThrow(/at least 32/);
  });

  it('rejects wildcard origins and broad proxy trust', () => {
    const env = { ...base, JWT_SECRET: 'a'.repeat(32) };
    for (const CORS_ORIGINS of ['*', 'null', 'https://*.example.com', 'https://example.com/path']) {
      expect(() => validateEnvironment({ ...env, CORS_ORIGINS })).toThrow(/CORS_ORIGINS/);
    }
    for (const TRUSTED_PROXY_IP of ['true', '1', '0.0.0.0/0', 'loopback']) {
      expect(() => validateEnvironment({ ...env, TRUSTED_PROXY_IP })).toThrow(/TRUSTED_PROXY_IP/);
    }
  });
});

it('checks storage with temporary files and refuses to share one directory across mounts', () => {
  const before = readdirSync(fixture.files);
  checkStorageRoots();
  expect(readdirSync(fixture.files)).toEqual(before);
  expect(() =>
    checkStorageRoots({
      filesPath: fixture.files,
      storagePath: fixture.storage,
      appDataPath: fixture.files,
    })
  ).toThrow(/APPDATA_PATH/);
});

it('refuses to create missing production mounts', () => {
  const missing = path.join(fixture.root, 'absent');
  vi.stubEnv('NODE_ENV', 'production');
  try {
    expect(() =>
      checkStorageRoots({ filesPath: missing, storagePath: fixture.storage, appDataPath: fixture.files })
    ).toThrow(/^FILES_PATH .*directory/);
    expect(fs.existsSync(missing)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each(['EACCES', 'EPERM', 'EROFS'])('identifies the unwritable mount on %s without printing its path', (code) => {
  using probe = vi.spyOn(fs, 'mkdtempDisposableSync');
  probe.mockImplementationOnce(() => {
    throw Object.assign(new Error(fixture.files), { code });
  });
  expect(() => checkStorageRoots()).toThrow(/^FILES_PATH .*STOWFINCH_UID.*STOWFINCH_GID/);
});

it('keeps private data roots separate from each other and the public web export', () => {
  const roots = { filesPath: fixture.files, storagePath: fixture.storage, appDataPath: path.join(fixture.root, 'app') };
  expect(() => checkStorageRoots({ ...roots, appDataPath: path.join(fixture.files, 'shelf') })).toThrow(/APPDATA_PATH/);
  expect(() => checkStorageRoots({ ...roots, webDistPath: fixture.root })).toThrow(/WEB_DIST_PATH/);
  expect(() => checkStorageRoots({ ...roots, webDistPath: path.join(fixture.files, 'shelf') })).toThrow(
    /WEB_DIST_PATH/
  );
});

describe('fileUri', () => {
  it('resolves the shelf root and relative paths with either separator', () => {
    expect(fileUri('shelf')).toBe('');
    expect(fileUri('shelf', '')).toBe('');
    expect(fileUri('shelf', 'safe\\nested', 'photo.jpg')).toBe('safe/nested/photo.jpg');
    expect(fileUri('shelf', 'safe/nested', 'photo.jpg')).toBe('safe/nested/photo.jpg');
  });

  it('rejects unsafe shelf IDs', () => {
    for (const id of [
      '',
      '.',
      '..',
      '../other',
      '..\\other',
      '/absolute',
      'C:\\absolute',
      '%2e%2e',
      'shelf%2fother',
      'shelf:other',
      '_system',
    ]) {
      expect.soft(() => fileUri(id), JSON.stringify(id)).toThrow(BadRequestException);
    }
  });

  it('rejects traversal, absolute paths and invalid path segments', () => {
    for (const segment of [
      '../shelf-other/file',
      'safe/../../shelf-other/file',
      '..\\shelf-other\\file',
      '/absolute/file',
      '\\absolute\\file',
      'C:\\absolute\\file',
      'C:relative',
      '\\\\server\\share\\file',
      '%2e%2e%2fsecret',
      '%252e%252e%255csecret',
      '%25%32%65%25%32%65%25%32%66secret',
      'safe/\0file',
    ]) {
      expect.soft(() => fileUri('shelf', segment), JSON.stringify(segment)).toThrow('api.filesInvalidPath');
    }
  });

  it('rejects links at any depth including the shelf root', () => {
    using scope = new FileScope();
    for (const link of ['inside-link', 'outside-link']) {
      expect(() => scope.directory('shelf', link)).toThrow('api.filesInvalidPath');
    }
    expect(() => scope.directory('linked-shelf')).toThrow('api.filesInvalidPath');
  });

  it.skipIf(process.platform !== 'win32')('rejects shelf IDs that alias another shelf by case', () => {
    using scope = new FileScope();
    expect(() => scope.directory('SHELF')).toThrow('api.filesInvalidPath');
  });
});

describe('storage shelf paths', () => {
  it('applies the same containment checks to synchronous and asynchronous lookups', async () => {
    const safePath = ['_media\\2026', '12', 'photo.jpg'];
    await expect(resolveStorageShelfPathAsync('shelf', ...safePath)).resolves.toBe(
      resolveStorageShelfPath('shelf', ...safePath)
    );
    for (const segment of ['%252e%252e/file', 'outside-link/file']) {
      expect(() => resolveStorageShelfPath('shelf', segment)).toThrow('api.filesInvalidPath');
      await expect(resolveStorageShelfPathAsync('shelf', segment)).rejects.toThrow('api.filesInvalidPath');
    }
  });

  it('keeps shelf files inside STORAGE_PATH and reserves underscore namespaces', () => {
    const tempDir = fixture.storage;
    expect(resolveStorageShelfPath('shelf', '_media', '2026', '12', 'photo.jpg')).toBe(
      path.join(tempDir, 'shelf', '_media', '2026', '12', 'photo.jpg')
    );
    expect(resolveStorageShelfPath('backups', 'photo.jpg')).toBe(path.join(tempDir, 'backups', 'photo.jpg'));
    expect(resolveStorageNamespacePath('_backups', 'source-key')).toBe(path.join(tempDir, '_backups', 'source-key'));
  });

  it('rejects non-reserved namespaces and paths outside a namespace', () => {
    for (const name of ['backups', '_', '']) {
      expect.soft(() => resolveStorageNamespacePath(name), JSON.stringify(name)).toThrow('api.filesInvalidPath');
    }
    for (const segment of ['../outside', '/absolute', 'C:\\absolute']) {
      expect.soft(() => resolveStorageNamespacePath('_backups', segment), segment).toThrow('api.filesInvalidPath');
    }
  });
});
