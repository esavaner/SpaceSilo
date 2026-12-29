import fs from 'node:fs';
import { join } from 'node:path';
import { buffer, text } from 'node:stream/consumers';
import type { Response } from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, expect, it, vi } from 'vitest';
import { storageFixture } from '../fixtures/storage';
import { createArchive } from '../../src/common/archive';
import { childPath, FileScope, reserveDirectoryForMove, visibleStats } from '../../src/common/file-scope';
import { listEntries, prepareTransfer, publish, purge } from '../../src/common/file-operations';
import { fileManifest } from '../../src/common/file-manifest';
import { createStreamableFile } from '../../src/common/stream-file';

let root: string;
let folder: string;
let other: string;

beforeEach(({ onTestFinished }) => {
  const fixture = storageFixture();
  onTestFinished(fixture.remove);
  root = fixture.files;
  folder = join(root, 'one', 'folder');
  other = join(root, 'two');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(other);
  fs.writeFileSync(join(folder, 'data'), 'own');
  fs.writeFileSync(join(other, 'data'), 'private');
});

it('distinguishes content, empty folders and source identity across full transfer trees', async () => {
  const read = async (shelf = 'one', path = 'folder') => {
    using scope = new FileScope();
    return await fileManifest(scope.entry(shelf, path));
  };
  fs.mkdirSync(join(folder, 'empty'));
  fs.writeFileSync(join(folder, 'zero'), '');
  const initial = await read();
  fs.cpSync(folder, join(other, 'copy'), { recursive: true });
  const copy = await read('two', 'copy');
  expect(copy.digest).toBe(initial.digest);
  expect(copy.revision).not.toBe(initial.revision);
  expect((await read()).revision).toBe(initial.revision);
  fs.writeFileSync(join(folder, 'data'), 'new');
  expect((await read()).digest).not.toBe(initial.digest);
  fs.writeFileSync(join(folder, 'data'), 'own');
  fs.rmdirSync(join(folder, 'empty'));
  expect((await read()).digest).not.toBe(initial.digest);
  fs.linkSync(join(other, 'data'), join(folder, 'alias'));
  await expect(read()).rejects.toThrow('api.filesInvalidPath');
});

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

it.each(['folder', 'shelf'])('keeps reads and mutations on the held %s during replacement', async (part) => {
  using scope = new FileScope();
  const parent = scope.directory('one', 'folder');
  if (part === 'folder') replace(folder, other);
  else replace(join(root, 'one'), other);
  expect((await visibleStats(parent, 'data'))?.size).toBe(3);
  const own = scope.child(parent, 'data');
  expect(fs.readFileSync(own.path, 'utf8')).toBe('own');
  const staged = join(root, 'staged');
  await prepareTransfer(own, { count: 0, bytes: 0 }, { copyTo: staged, acrossShelves: false });
  expect(publish(staged, parent, 'data', false)).toBe('data (1)');
  expect(publish(childPath(parent.path, 'data (1)'), parent, 'renamed', false)).toBe('renamed');
  expect(fs.readFileSync(childPath(parent.path, 'renamed'), 'utf8')).toBe('own');
  await purge(parent, 'renamed');
  expect(fs.readdirSync(other)).toEqual(['data']);
  expect(fs.readFileSync(join(other, 'data'), 'utf8')).toBe('private');
});

it('orders names before inspecting a page and counts only safe entries', async () => {
  for (let i = 0; i < 50; i++) fs.writeFileSync(join(folder, 'z' + i), '');
  fs.mkdirSync(join(folder, 'z-folder'));
  fs.linkSync(join(other, 'data'), join(folder, 'a-private'));
  using lookups = vi.spyOn(fs.promises, process.platform === 'win32' ? 'lstat' : 'open');
  const first: string[] = [];
  for await (const { name } of listEntries('one', 'folder', { entrySort: { sort: 'name', order: 1 } })) {
    first.push(name);
    if (first.length === 2) break;
  }
  expect(first).toEqual(['z-folder', 'data']);
  expect(lookups.mock.calls.length).toBeLessThan(50);
});

it('inspects only search candidates and folders, keeping unsafe matches hidden', async () => {
  for (let i = 0; i < 50; i++) fs.writeFileSync(join(folder, 'other' + i), '');
  fs.mkdirSync(join(folder, 'nested'));
  fs.linkSync(join(other, 'data'), join(folder, 'data-private'));
  using lookups = vi.spyOn(fs.promises, process.platform === 'win32' ? 'lstat' : 'open');
  const entries: string[] = [];
  const includeFile = (uri: string) => uri.includes('folder/data');
  for await (const { name } of listEntries('one', 'folder', { includeFile })) entries.push(name);
  expect(entries.sort()).toEqual(['data', 'nested']);
  expect(lookups.mock.calls.length).toBeLessThan(5);
});

it('stops a canceled search even when no file matches', async () => {
  const controller = new AbortController();
  fs.writeFileSync(join(folder, 'second'), '');
  const includeFile = vi.fn(() => {
    controller.abort();
    return false;
  });
  const entries = listEntries('one', 'folder', { includeFile, signal: controller.signal });
  await expect(entries.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(includeFile).toHaveBeenCalledOnce();
});

it('treats a move onto the same name as a collision', () => {
  using scope = new FileScope();
  const parent = scope.directory('one', 'folder');
  expect(publish(childPath(parent.path, 'data'), parent, 'data', false)).toBe('data (1)');
  expect(fs.readFileSync(join(folder, 'data (1)'), 'utf8')).toBe('own');
});

it('bounds concurrent file copies and releases a slot after failure', async () => {
  using scope = new FileScope();
  const file = scope.entry('one', 'folder/data');
  const resume = Promise.withResolvers<void>();
  const copyFile = fs.promises.copyFile;
  using copy = vi.spyOn(fs.promises, 'copyFile');
  copy.mockImplementation(async (...args) => {
    await resume.promise;
    await copyFile(...args);
  });
  const pending = ['folder/data', 'second', 'third'].map((name) =>
    prepareTransfer(file, { count: 0, bytes: 0 }, { copyTo: join(root, 'one', name), acrossShelves: false })
  );
  const started = copy.mock.calls.length;
  resume.resolve();
  const results = await Promise.allSettled(pending);
  expect(started).toBe(2);
  expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  expect(fs.readFileSync(join(root, 'one', 'third'), 'utf8')).toBe('own');
});

it('refuses to move a tree with a held descendant across shelves', async () => {
  fs.mkdirSync(join(folder, 'nested'));
  using scope = new FileScope();
  const tree = scope.entry('one', 'folder');
  const prepare = () => prepareTransfer(tree, { count: 0, bytes: 0 }, { acrossShelves: true });
  {
    using reader = new FileScope();
    reader.directory('one', 'folder/nested');
    await expect(prepare()).rejects.toThrow('api.commonConflict');
  }
  await expect(prepare()).resolves.toBeUndefined();
});

it('opens a download before releasing the file scope', async () => {
  const response = { req: { headers: {}, query: {} }, setHeader() {}, vary() {} } as unknown as Response;
  const download = async () => {
    using scope = new FileScope();
    return await createStreamableFile(scope.entry('one', 'folder/data').path, response, 'data.txt');
  };
  const stream = (await download()).getStream() as fs.ReadStream;
  expect(stream.pending).toBe(false);
  expect(await text(stream)).toBe('own');
});

it('resolves a ZIP folder once per pass and releases it after streaming its children', async () => {
  for (let i = 0; i < 10; i++) fs.writeFileSync(join(folder, 'file-' + i), String(i));
  using folders = vi.spyOn(FileScope.prototype, 'directory');
  const zip = await createArchive('one', { paths: ['folder'] }, new AbortController().signal);
  const entries = unzipSync(await buffer(zip.getStream()));
  expect(strFromU8(entries['folder/file-9']!)).toBe('9');
  expect(Object.keys(entries)).toHaveLength(12);
  expect(folders.mock.calls.filter(([, path]) => path === 'folder').length).toBeLessThanOrEqual(2);
  using scope = new FileScope();
  reserveDirectoryForMove(scope.directory('one', 'folder'));
});

it('blocks moving a ZIP folder across shelves and releases it after a queued file changes', async () => {
  fs.writeFileSync(join(folder, 'next'), 'before');
  const paths = ['folder/data', 'folder/next'];
  const zip = await createArchive('one', { paths }, new AbortController().signal);
  using scope = new FileScope();
  const parent = scope.directory('one', 'folder');
  expect(() => reserveDirectoryForMove(parent)).toThrow('api.commonConflict');
  fs.writeFileSync(join(folder, 'next'), 'changed while queued');
  await expect(buffer(zip.getStream())).rejects.toThrow('Archive stream interrupted');
  reserveDirectoryForMove(parent);
});

it('releases the ZIP folder when the client aborts during a read', async () => {
  const controller = new AbortController();
  fs.writeFileSync(join(folder, 'data'), Buffer.alloc(1024 * 1024));
  const zip = await createArchive('one', { paths: ['folder/data'] }, controller.signal);
  const read = async () => {
    let bytes = 0;
    for await (const chunk of zip.getStream()) {
      bytes += chunk.length;
      if (bytes > 64 * 1024) controller.abort();
    }
  };
  await expect(read()).rejects.toThrow('Archive stream interrupted');
  using scope = new FileScope();
  reserveDirectoryForMove(scope.directory('one', 'folder'));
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

it('copies and purges multiple directory batches while skipping unsafe aliases', async () => {
  using scope = new FileScope();
  const parent = scope.directory('one');
  const source = scope.child(parent, 'folder');
  for (let i = 0; i < 80; i++) fs.writeFileSync(join(folder, String(i)), 'x');
  fs.linkSync(join(other, 'data'), join(folder, 'alias'));
  fs.symlinkSync(other, join(folder, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  const usage = { count: 0, bytes: 0 };
  await prepareTransfer(source, usage, { copyTo: join(root, 'one', 'copy'), acrossShelves: false });
  expect(usage).toEqual({ count: 81, bytes: 83 });
  expect(fs.readdirSync(join(root, 'one', 'copy'))).toHaveLength(81);
  await purge(parent, 'copy');
  expect(fs.existsSync(join(root, 'one', 'copy'))).toBe(false);
  expect(fs.readFileSync(join(other, 'data'), 'utf8')).toBe('private');
});
