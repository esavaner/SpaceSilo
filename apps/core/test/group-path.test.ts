import { BadRequestException } from '@nestjs/common';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateEnvironment } from '../src/common/env.validation';
import {
  resolveGroupPath,
  resolveStorageGroupPath,
  resolveStorageGroupPathAsync,
  resolveStorageNamespacePath,
} from '../src/common/group-path';

let tempDir: string;
let filesRoot: string;
let groupRoot: string;

beforeAll(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'spacesilo-group-path-'));
  filesRoot = path.join(tempDir, 'files');
  groupRoot = path.join(filesRoot, 'group');
  const safeDir = path.join(groupRoot, 'safe');
  const otherGroup = path.join(filesRoot, 'group-other');
  const storageGroup = path.join(tempDir, 'group');
  mkdirSync(safeDir, { recursive: true });
  mkdirSync(otherGroup);
  mkdirSync(storageGroup);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(safeDir, path.join(groupRoot, 'inside-link'), linkType);
  symlinkSync(otherGroup, path.join(groupRoot, 'outside-link'), linkType);
  symlinkSync(otherGroup, path.join(filesRoot, 'linked-group'), linkType);
  symlinkSync(otherGroup, path.join(storageGroup, 'outside-link'), linkType);
  validateEnvironment({
    DATABASE_URL: 'unused',
    FILES_PATH: filesRoot,
    STORAGE_PATH: tempDir,
    APPDATA_PATH: tempDir,
    JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-chars',
  });
});

afterAll(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('validateEnvironment JWT_SECRET', () => {
  const base = { DATABASE_URL: 'unused', FILES_PATH: 'f', STORAGE_PATH: 's', APPDATA_PATH: 'a' };

  it('rejects a missing or short secret', () => {
    expect(() => validateEnvironment(base)).toThrow(/JWT_SECRET/);
    expect(() => validateEnvironment({ ...base, JWT_SECRET: '123' })).toThrow(/at least 32/);
  });
});

describe('resolveGroupPath', () => {
  it('resolves the group root and relative paths with either separator', () => {
    expect(resolveGroupPath('group')).toBe(groupRoot);
    expect(resolveGroupPath('group', '')).toBe(groupRoot);
    expect(resolveGroupPath('group', 'safe\\nested', 'photo.jpg')).toBe(
      path.join(groupRoot, 'safe', 'nested', 'photo.jpg')
    );
    expect(resolveGroupPath('group', 'safe/nested', 'photo.jpg')).toBe(
      path.join(groupRoot, 'safe', 'nested', 'photo.jpg')
    );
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
    expect(() => resolveGroupPath(groupId)).toThrow(BadRequestException);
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
    expect(() => resolveGroupPath('group', segment)).toThrow('api.files.invalidPath');
  });

  it('allows links within the group but rejects links to another group, including the group root', () => {
    expect(resolveGroupPath('group', 'inside-link', 'new', 'file.txt')).toBe(
      path.join(groupRoot, 'inside-link', 'new', 'file.txt')
    );
    expect(() => resolveGroupPath('group', 'outside-link', 'file.txt')).toThrow('api.files.invalidPath');
    expect(() => resolveGroupPath('linked-group')).toThrow('api.files.invalidPath');
  });

  it.skipIf(process.platform !== 'win32')('rejects group IDs that alias another group by case', () => {
    expect(() => resolveGroupPath('GROUP')).toThrow('api.files.invalidPath');
  });
});

describe('storage group paths', () => {
  it('applies the same containment checks to synchronous and asynchronous lookups', async () => {
    const safePath = ['_media\\2026', '12', 'photo.jpg'];
    await expect(resolveStorageGroupPathAsync('group', ...safePath)).resolves.toBe(
      resolveStorageGroupPath('group', ...safePath)
    );
    for (const segment of ['%252e%252e/file', 'outside-link/file']) {
      expect(() => resolveStorageGroupPath('group', segment)).toThrow('api.files.invalidPath');
      await expect(resolveStorageGroupPathAsync('group', segment)).rejects.toThrow('api.files.invalidPath');
    }
  });

  it('keeps group files inside STORAGE_PATH and reserves underscore namespaces', () => {
    expect(resolveStorageGroupPath('group', '_media', '2026', '12', 'photo.jpg')).toBe(
      path.join(tempDir, 'group', '_media', '2026', '12', 'photo.jpg')
    );
    expect(resolveStorageGroupPath('backups', 'photo.jpg')).toBe(path.join(tempDir, 'backups', 'photo.jpg'));
    expect(resolveStorageNamespacePath('_backups', 'source-key')).toBe(path.join(tempDir, '_backups', 'source-key'));
  });

  it.each(['backups', 'group', '', '.'])('rejects a non-reserved namespace: %s', (namespace) => {
    expect(() => resolveStorageNamespacePath(namespace)).toThrow('api.files.invalidPath');
  });

  it.each(['../outside', '/absolute', 'C:\\absolute'])('rejects an unsafe reserved path: %s', (segment) => {
    expect(() => resolveStorageNamespacePath('_backups', segment)).toThrow('api.files.invalidPath');
  });
});
