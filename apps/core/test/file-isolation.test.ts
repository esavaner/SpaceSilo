import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { validateEnvironment } from '../src/common/env.validation';
import { childPath, FileScope, visibleStats } from '../src/common/file-scope';
import { prepareTransfer, publish, purge } from '../src/common/file-operations';

let root: string;
let folder: string;
let other: string;

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'spacesilo-isolation-'));
  folder = join(root, 'one', 'folder');
  other = join(root, 'two');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(other);
  fs.writeFileSync(join(folder, 'data'), 'own');
  fs.writeFileSync(join(other, 'data'), 'private');
  validateEnvironment({
    DATABASE_URL: 'unused',
    FILES_PATH: root,
    STORAGE_PATH: root,
    APPDATA_PATH: root,
    JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-chars',
  });
});

afterEach(() => fs.rmSync(root, { force: true, recursive: true }));

// Interleave the replacement at the lookup/use boundary without timing a background loop.
function replace(location: string, target: string) {
  const rename = () => fs.renameSync(location, location + '-old');
  if (process.platform === 'win32') {
    expect(rename).toThrow(/EBUSY|EPERM|EACCES/);
  } else {
    rename();
    fs.symlinkSync(target, location);
  }
}

it.each(['folder', 'group'])('keeps reads and mutations on the held %s during replacement', async (part) => {
  using scope = new FileScope();
  const parent = scope.directory('one', 'folder');
  if (part === 'folder') replace(folder, other);
  else replace(join(root, 'one'), other);
  expect((await visibleStats(parent, 'data'))?.size).toBe(3);
  const own = scope.child(parent, 'data');
  expect(fs.readFileSync(own.path, 'utf8')).toBe('own');
  const staged = join(root, 'staged');
  prepareTransfer(own, { count: 0, bytes: 0 }, { copyTo: staged, acrossGroups: false });
  expect(publish(staged, parent, 'data', false)).toBe('data (1)');
  expect(publish(childPath(parent.path, 'data (1)'), parent, 'renamed', false)).toBe('renamed');
  expect(fs.readFileSync(childPath(parent.path, 'renamed'), 'utf8')).toBe('own');
  await purge(parent, 'renamed');
  expect(fs.readdirSync(other)).toEqual(['data']);
  expect(fs.readFileSync(join(other, 'data'), 'utf8')).toBe('private');
});

it('treats a move onto the same name as a collision', () => {
  using scope = new FileScope();
  const parent = scope.directory('one', 'folder');
  expect(publish(childPath(parent.path, 'data'), parent, 'data', false)).toBe('data (1)');
  expect(fs.readFileSync(join(folder, 'data (1)'), 'utf8')).toBe('own');
});

it.runIf(process.platform === 'linux')('refuses to move a tree with a held descendant across groups', () => {
  fs.mkdirSync(join(folder, 'nested'));
  using scope = new FileScope();
  const tree = scope.entry('one', 'folder');
  const prepare = () => prepareTransfer(tree, { count: 0, bytes: 0 }, { acrossGroups: true });
  {
    using reader = new FileScope();
    reader.directory('one', 'folder/nested');
    expect(prepare).toThrow('api.commonConflict');
  }
  expect(prepare).not.toThrow();
});

it('holds the original leaf until a reader opens it and refuses new aliases', () => {
  using scope = new FileScope();
  const file = scope.entry('one', 'folder/data');
  replace(join(folder, 'data'), join(other, 'data'));
  expect(fs.readFileSync(file.path, 'utf8')).toBe('own');
  if (process.platform !== 'win32') expect(() => scope.entry('one', 'folder/data')).toThrow('api.filesInvalidPath');
  fs.linkSync(join(other, 'data'), join(folder, 'alias'));
  expect(() => scope.entry('one', 'folder/alias')).toThrow('api.filesInvalidPath');
});

it('purges a tree without traversing a replaced child', async () => {
  using scope = new FileScope();
  const parent = scope.directory('one');
  fs.symlinkSync(other, join(folder, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await purge(parent, 'folder');
  expect(fs.existsSync(folder)).toBe(false);
  expect(fs.readFileSync(join(other, 'data'), 'utf8')).toBe('private');
});
