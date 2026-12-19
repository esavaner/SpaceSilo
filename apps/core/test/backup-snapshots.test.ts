import { transferChunkSize } from '@repo/shared/common';
import type { Backup, BackupStatsResponse } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { BackupCall } from '../src/common/backup-peer';
import {
  listSnapshots,
  receiveSnapshot,
  runSnapshot,
  snapshotDirectory,
  snapshotEntries,
  snapshotPath,
} from '../src/common/backup-snapshots';
import { expiredSnapshots } from '../src/common/backup-snapshot-store';
import { validateEnvironment } from '../src/common/env.validation';

let root: string;
let group: string;
let backup: Backup;
let transferred: number;
const call: BackupCall = async <T>(op: string, data: unknown, bytes: Buffer = Buffer.alloc(0)) => {
  transferred += bytes.length;
  return (await receiveSnapshot(backup, op, data, bytes)) as T;
};
const run = (send = call) => runSnapshot(backup, join(root, 'notes'), send, new AbortController().signal);

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'spacesilo-snapshots-'));
  group = join(root, 'files', 'one');
  await fs.mkdir(group, { recursive: true });
  await fs.mkdir(join(root, 'storage'));
  validateEnvironment({
    DATABASE_URL: 'unused',
    FILES_PATH: join(root, 'files'),
    STORAGE_PATH: join(root, 'storage'),
    APPDATA_PATH: join(root, 'app'),
    JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-chars',
  });
  backup = { id: randomUUID(), updatedAt: new Date(), daily: 1, weekly: 0, monthly: 0, copyFiles: true } as Backup;
  transferred = 0;
});

afterEach(() => fs.rm(root, { force: true, recursive: true }));

it('retains older content, links unchanged entries, and prunes only expired generations', async () => {
  await fs.mkdir(join(group, 'empty'));
  await fs.writeFile(join(group, 'empty.txt'), '');
  await fs.writeFile(join(group, 'kept'), 'ok');
  await fs.writeFile(join(group, 'deleted'), 'old');
  await fs.writeFile(join(group, 'modified'), 'before');
  await fs.mkdir(join(root, 'files', '_trash'));
  await fs.writeFile(join(root, 'files', '_trash', 'private'), 'private');
  const stats = await run();
  expect(stats.totalCount).toBe(4);
  expect(stats.totalSizeBytes).toBe(11);
  expect(transferred).toBe(11);
  const [first] = await listSnapshots(backup);
  await fs.unlink(join(group, 'deleted'));
  await fs.writeFile(join(group, 'modified'), 'change');
  await run();
  expect(transferred).toBe(17);
  const [second, prior] = await listSnapshots(backup);
  expect(prior).toEqual(first);
  const retained = join(snapshotDirectory(backup, first.id), 'files', 'one');
  const current = join(snapshotDirectory(backup, second.id), 'files', 'one');
  expect(await fs.readFile(join(retained, 'deleted'), 'utf8')).toBe('old');
  expect(await fs.readFile(join(retained, 'modified'), 'utf8')).toBe('before');
  expect(await fs.readFile(join(current, 'modified'), 'utf8')).toBe('change');
  expect((await fs.stat(join(current, 'kept'))).ino).toBe((await fs.stat(join(retained, 'kept'))).ino);
  expect((await fs.stat(join(current, 'empty'))).isDirectory()).toBe(true);
  await expect(fs.stat(join(current, 'deleted'))).rejects.toMatchObject({ code: 'ENOENT' });
  await run();
  expect(transferred).toBe(17);
  expect(await listSnapshots(backup)).toHaveLength(2);
  await expect(fs.stat(retained)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(join(current, 'kept'), 'utf8')).toBe('ok');
});

it('resumes interrupted chunks and never publishes bytes that fail verification', async () => {
  const data = Buffer.alloc(transferChunkSize + 13, 9);
  await fs.writeFile(join(group, 'large'), data);
  await expect(
    run(async <T>(op: string, meta: unknown, bytes?: Buffer) => {
      const result = await call<T>(op, meta, bytes);
      if (op === 'snapshot.write') throw new Error('Dropped response');
      return result;
    })
  ).rejects.toThrow('Dropped response');
  expect(await listSnapshots(backup)).toEqual([]);
  expect(transferred).toBe(transferChunkSize);
  await run();
  expect(transferred).toBe(data.length);
  const [saved] = await listSnapshots(backup);
  expect(data.equals(await fs.readFile(join(snapshotDirectory(backup, saved.id), 'files', 'one', 'large')))).toBe(true);
  await fs.writeFile(join(group, 'extra'), 'added');
  await expect(
    run((op, meta, bytes) => call(op, meta, bytes?.length ? Buffer.alloc(bytes.length) : bytes))
  ).rejects.toThrow('api.file.verificationFailed');
  expect(await listSnapshots(backup)).toEqual([saved]);
  await run();
  expect(await listSnapshots(backup)).toHaveLength(2);
});

it('skips reserved roots, pages large manifests and reuses exported notes by content', async () => {
  backup.copyPhotos = true;
  backup.copyNotes = true;
  await fs.mkdir(join(root, 'notes', 'data'), { recursive: true });
  await fs.writeFile(join(root, 'notes', 'manifest.json'), '{}');
  await fs.writeFile(join(root, 'notes', 'data', 'one.json'), '{}');
  await fs.mkdir(join(root, 'storage', '_uploads'), { recursive: true });
  await fs.writeFile(join(root, 'storage', '_uploads', 'private'), 'private');
  await fs.mkdir(join(root, 'storage', 'gallery'));
  await fs.writeFile(join(root, 'storage', '.DS_Store'), 'ignored');
  await fs.writeFile(join(root, 'storage', 'gallery', 'photo'), 'jpg');
  await Promise.all(Array.from({ length: 130 }, (_, i) => fs.writeFile(join(group, 'ż-' + i), 'a')));
  const stats = await run(async <T>(op: string, data: unknown, bytes?: Buffer) => {
    if (op === 'snapshot.plan') await fs.mkdir(join(root, 'files', '_uploads'), { recursive: true });
    return call<T>(op, data, bytes);
  });
  expect(stats.notes).toEqual({ count: 1, sizeBytes: 4 });
  expect(stats.photos).toEqual({ count: 1, sizeBytes: 3 });
  expect(stats.files).toEqual({ count: 130, sizeBytes: 130 });
  await fs.writeFile(join(root, 'notes', 'data', 'one.json'), '{}');
  await run();
  expect(transferred).toBe(137);
  const [latest] = await listSnapshots(backup);
  const collect = async (start = 0) => {
    const result = [];
    for await (const entry of snapshotEntries(backup, latest.id, start)) result.push(entry);
    return result;
  };
  const entries = await collect();
  const offset = Buffer.byteLength(JSON.stringify(entries[0]) + '\n');
  expect(await collect(offset)).toEqual(entries.slice(1));
});

it('rejects invalid peer paths, missing source roots, unsafe links, and incomplete commits', async () => {
  await fs.writeFile(join(group, 'data'), 'content');
  await run();
  const [saved] = await listSnapshots(backup);
  for (const traversal of ['files/../stats.json', 'files/one/..\\..', 'photos/_backups', 'files//path']) {
    expect(() => snapshotPath(root, traversal)).toThrow('api.filesInvalidPath');
  }
  await fs.link(join(group, 'data'), join(group, 'extra'));
  await expect(run()).rejects.toThrow('api.filesInvalidPath');
  await fs.rename(join(root, 'files'), join(root, 'offline'));
  await expect(run()).rejects.toThrow();
  const id = await call('snapshot.begin', { sourceCreatedAt: new Date().toISOString() });
  await expect(call('snapshot.commit', { id, digest: '0'.repeat(64) })).rejects.toThrow();
  expect(await listSnapshots(backup)).toEqual([saved]);
});

it('invalidates staged work when the receiver re-approves the pair', async () => {
  const id = await call('snapshot.begin', { sourceCreatedAt: new Date().toISOString() });
  backup = { ...backup, updatedAt: new Date(+backup.updatedAt + 1) };
  await expect(
    call('snapshot.plan', {
      id,
      entries: [{ path: 'files', size: 0, mtimeMs: 1, version: 'a'.repeat(64), directory: true }],
    })
  ).rejects.toThrow('api.file.verificationFailed');
  await run();
  expect(await listSnapshots(backup)).toHaveLength(1);
});

it('retransmits a missing receiver file and refuses to recreate an unavailable storage root', async () => {
  await fs.writeFile(join(group, 'file'), 'original');
  await run();
  const [first] = await listSnapshots(backup);
  await fs.unlink(join(snapshotDirectory(backup, first.id), 'files', 'one', 'file'));
  await run();
  expect(transferred).toBe(16);
  const [second] = await listSnapshots(backup);
  expect(await fs.readFile(join(snapshotDirectory(backup, second.id), 'files', 'one', 'file'), 'utf8')).toBe(
    'original'
  );
  await fs.rename(join(root, 'storage'), join(root, 'offline'));
  await expect(run()).rejects.toThrow();
  await expect(fs.stat(join(root, 'storage'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps the newest dated representatives of daily, Monday-based weekly and monthly buckets', () => {
  const snapshots = ['03-16', '03-15', '03-14', '03-10', '03-08', '02-02', '01-01'].map((day) => ({
    id: day,
    createdAt: '2026-' + day + 'T12:00:00.000Z',
    sourceCreatedAt: '',
    stats: {} as BackupStatsResponse,
  }));
  const policy = { daily: 2, weekly: 2, monthly: 2 };
  expect(expiredSnapshots(snapshots, policy).map((s) => s.id)).toEqual(['03-10', '01-01']);
});
