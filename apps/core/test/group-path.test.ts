import { BadRequestException } from '@nestjs/common';
import { mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkStorageRoots, FileScope } from '../src/common/file-scope';
import { validateEnvironment } from '../src/common/env.validation';
import { storageFixture } from './storage-fixture';
import {
  fileUri,
  resolveStorageGroupPath,
  resolveStorageGroupPathAsync,
  resolveStorageNamespacePath,
} from '../src/common/group-path';

let fixture: ReturnType<typeof storageFixture>;

beforeAll(() => {
  fixture = storageFixture();
  const filesRoot = fixture.files;
  const groupRoot = path.join(filesRoot, 'group');
  const safeDir = path.join(groupRoot, 'safe');
  const otherGroup = path.join(filesRoot, 'group-other');
  const storageGroup = path.join(fixture.storage, 'group');
  mkdirSync(safeDir, { recursive: true });
  mkdirSync(otherGroup);
  mkdirSync(storageGroup, { recursive: true });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(safeDir, path.join(groupRoot, 'inside-link'), linkType);
  symlinkSync(otherGroup, path.join(groupRoot, 'outside-link'), linkType);
  symlinkSync(otherGroup, path.join(filesRoot, 'linked-group'), linkType);
  symlinkSync(otherGroup, path.join(storageGroup, 'outside-link'), linkType);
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

it('keeps private data roots separate from each other and the public web export', () => {
  const roots = { filesPath: fixture.files, storagePath: fixture.storage, appDataPath: path.join(fixture.root, 'app') };
  expect(() => checkStorageRoots({ ...roots, appDataPath: path.join(fixture.files, 'group') })).toThrow(/APPDATA_PATH/);
  expect(() => checkStorageRoots({ ...roots, webDistPath: fixture.root })).toThrow(/WEB_DIST_PATH/);
  expect(() => checkStorageRoots({ ...roots, webDistPath: path.join(fixture.files, 'group') })).toThrow(
    /WEB_DIST_PATH/
  );
});

describe('fileUri', () => {
  it('resolves the group root and relative paths with either separator', () => {
    expect(fileUri('group')).toBe('');
    expect(fileUri('group', '')).toBe('');
    expect(fileUri('group', 'safe\\nested', 'photo.jpg')).toBe('safe/nested/photo.jpg');
    expect(fileUri('group', 'safe/nested', 'photo.jpg')).toBe('safe/nested/photo.jpg');
  });

  it.each([
    '',
    '.',
    '..',
    '../other',
    '..\\other',
    '/absolute',
    'C:\\absolute',
    '%2e%2e',
    'group%2fother',
    'group:other',
    '_system',
  ])('rejects an unsafe group ID: %s', (groupId) => {
    expect(() => fileUri(groupId)).toThrow(BadRequestException);
  });

  it.each([
    '../group-other/file',
    'safe/../../group-other/file',
    '..\\group-other\\file',
    '/absolute/file',
    '\\absolute\\file',
    'C:\\absolute\\file',
    'C:relative',
    '\\\\server\\share\\file',
    '%2e%2e%2fsecret',
    '%252e%252e%255csecret',
    '%25%32%65%25%32%65%25%32%66secret',
    'safe/\0file',
  ])('rejects unsafe path segments: %s', (segment) => {
    expect(() => fileUri('group', segment)).toThrow('api.filesInvalidPath');
  });

  it('rejects links at any depth including the group root', () => {
    using scope = new FileScope();
    for (const link of ['inside-link', 'outside-link']) {
      expect(() => scope.directory('group', link)).toThrow('api.filesInvalidPath');
    }
    expect(() => scope.directory('linked-group')).toThrow('api.filesInvalidPath');
  });

  it.skipIf(process.platform !== 'win32')('rejects group IDs that alias another group by case', () => {
    using scope = new FileScope();
    expect(() => scope.directory('GROUP')).toThrow('api.filesInvalidPath');
  });
});

describe('storage group paths', () => {
  it('applies the same containment checks to synchronous and asynchronous lookups', async () => {
    const safePath = ['_media\\2026', '12', 'photo.jpg'];
    await expect(resolveStorageGroupPathAsync('group', ...safePath)).resolves.toBe(
      resolveStorageGroupPath('group', ...safePath)
    );
    for (const segment of ['%252e%252e/file', 'outside-link/file']) {
      expect(() => resolveStorageGroupPath('group', segment)).toThrow('api.filesInvalidPath');
      await expect(resolveStorageGroupPathAsync('group', segment)).rejects.toThrow('api.filesInvalidPath');
    }
  });

  it('keeps group files inside STORAGE_PATH and reserves underscore namespaces', () => {
    const tempDir = fixture.storage;
    expect(resolveStorageGroupPath('group', '_media', '2026', '12', 'photo.jpg')).toBe(
      path.join(tempDir, 'group', '_media', '2026', '12', 'photo.jpg')
    );
    expect(resolveStorageGroupPath('backups', 'photo.jpg')).toBe(path.join(tempDir, 'backups', 'photo.jpg'));
    expect(resolveStorageNamespacePath('_backups', 'source-key')).toBe(path.join(tempDir, '_backups', 'source-key'));
  });

  it.each(['backups', 'group', '', '.'])('rejects a non-reserved namespace: %s', (namespace) => {
    expect(() => resolveStorageNamespacePath(namespace)).toThrow('api.filesInvalidPath');
  });

  it.each(['../outside', '/absolute', 'C:\\absolute'])('rejects an unsafe reserved path: %s', (segment) => {
    expect(() => resolveStorageNamespacePath('_backups', segment)).toThrow('api.filesInvalidPath');
  });
});
