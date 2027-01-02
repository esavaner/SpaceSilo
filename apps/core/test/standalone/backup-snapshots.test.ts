import 'reflect-metadata';
import { transferChunkSize } from '@repo/shared/common';
import { Prisma, type Backup, type BackupStatsResponse } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BackupCall } from '../../src/common/backup-peer';
import { snapshotPath } from '../../src/common/backup-manifest';
import { browseSnapshots, receiveRestore, restoreBackup } from '../../src/common/backup-restore';
import type { PrismaService } from '../../src/common/prisma.service';
import { cleanupSnapshot, receiveSnapshot, recoverPublication } from '../../src/common/backup-snapshot-receiver';
import { runSnapshot } from '../../src/common/backup-snapshots';
import { BackupProgress, BackupQueue, stallInterval, UploadLimit } from '../../src/common/backup-work';
import { BackupSpaceService } from '../../src/services/backup-space.service';
import { DriveMount, inspectDrive, linuxMount, type MountedDrive } from '../../src/common/drive-mount';
import { windowsVolume } from '../../src/common/windows-volume';
import {
  expiredSnapshots,
  listSnapshots,
  snapshotDirectory,
  snapshotEntries,
} from '../../src/common/backup-snapshot-store';
import { seedFiles, storageFixture } from '../fixtures/storage';

let root: string;
let shelf: string;
let backup: Backup;
let transferred: number;
const call: BackupCall = async <T>(op: string, data: unknown, bytes: Buffer = Buffer.alloc(0)) => {
  transferred += bytes.length;
  return (await receiveSnapshot(prisma, backup, op, data, bytes)) as T;
};

const publish = (send = call) =>
  runSnapshot(backup, join(root, 'notes'), send, new AbortController().signal, async () => {});
const run = async (send = call) => (await publish(send)).stats;
const restore: BackupCall = <T>(op: string, data: unknown) => receiveRestore(backup, op, data) as Promise<T>;
const update = vi.fn(async ({ data }) => {
  backup = { ...backup, ...data, runCount: backup.runCount + (data.runCount?.increment ?? 0) };
  if (data.pendingWrite === Prisma.DbNull) backup.pendingWrite = null;
  return backup;
});
const prisma = {
  backup: { update },
  backupPin: { findMany: async () => [] },
  recoveryGrant: { findMany: async () => [] },
  shelf: { findFirst: async () => ({ id: 'one' }) },
} as unknown as PrismaService;

beforeEach(async ({ onTestFinished }) => {
  const fixture = storageFixture();
  onTestFinished(fixture.remove);
  root = fixture.root;
  shelf = join(fixture.files, 'one');
  await fs.mkdir(shelf, { recursive: true });
  await fs.mkdir(fixture.storage);
  backup = {
    id: randomUUID(),
    updatedAt: new Date(),
    runCount: 0,
    daily: 1,
    weekly: 0,
    monthly: 0,
    copyFiles: true,
  } as Backup;
  transferred = 0;
});

it('distinguishes an unconfigured drive parent from a disconnected disk', async () => {
  await using handles = new AsyncDisposableStack();
  using _parent = vi.spyOn(fs, 'lstat').mockResolvedValueOnce(await fs.stat(import.meta.filename));
  await expect(new DriveMount().open(handles)).rejects.toThrow('api.backup.driveNotConfigured');
  expect(() => linuxMount('', '45')).toThrow('api.backup.driveMissing');
});

it.runIf(windowsVolume)('rejects Windows subfolders and network shares and flushes a local directory', async () => {
  await using handles = new AsyncDisposableStack();
  for (const path of ['F:/backups', 'F:/../', '//server/share', 'relative']) {
    expect(() => windowsVolume!.open(path, handles)).toThrow('api.backup.driveInvalid');
  }
  await new DriveMount().syncDirectory(shelf);
  await fs.rmdir(shelf);
});

it('requires the open drive to be a whole local mount without overmounts', () => {
  const root = '/mnt/stowfinch/drive';
  const record = '45 32 8:16 / ' + root + ' rw,nosuid master:1 - xfs /dev/mapper/unlocked rw,attr2';
  expect(linuxMount(record, '45')).toEqual({ mode: 'rw', ntfs: false });
  expect(linuxMount(record.replace('xfs', 'ntfs3'), '45')).toEqual({ mode: 'rw', ntfs: true });
  expect(linuxMount(record.replace('xfs', 'ntfs3').replace('rw,attr2', 'ro'), '45').mode).toBe('ro');
  expect(linuxMount(record.replace('xfs', 'ext4').replace('rw,nosuid', 'ro,nosuid'), '45').mode).toBe('ro');
  expect(linuxMount(record.replace('rw,attr2', 'ro,attr2'), '45').mode).toBe('ro');
  for (const table of [
    '',
    record.replace('45 ', '46 '),
    record.replace(' / ', ' /subdir '),
    record.replace('xfs', 'exfat'),
    record.replace('xfs', 'fuseblk'),
    record.replace('/dev/mapper/unlocked', 'tmpfs'),
    record.replace(root, root + '2'),
    record + '\n' + record,
    record + '\n' + record.replace(root, root + '/.stowfinch/files'),
  ])
    expect(() => linuxMount(table, '45'), table).toThrow();
});

it('allows NTFS system directories on a blank disk but rejects user files and lookalikes', async () => {
  const disk = join(root, 'disk');
  const mount: MountedDrive = {
    root: disk,
    instance: 'disk',
    ntfs: true,
    mode: 'rw',
    check: async () => {},
    syncRoot: async () => {},
  };
  await fs.mkdir(join(disk, 'System Volume Information'), { recursive: true });
  await fs.mkdir(join(disk, '$RECYCLE.BIN'));
  expect(await inspectDrive(mount)).toBeUndefined();
  await expect(inspectDrive({ ...mount, ntfs: false })).rejects.toThrow('api.backup.driveNotEmpty');
  await fs.writeFile(join(disk, 'photo.jpg'), 'data');
  await expect(inspectDrive(mount)).rejects.toThrow('api.backup.driveNotEmpty');
  await fs.unlink(join(disk, 'photo.jpg'));
  await fs.rmdir(join(disk, '$RECYCLE.BIN'));
  await fs.writeFile(join(disk, '$RECYCLE.BIN'), 'data');
  await expect(inspectDrive(mount)).rejects.toThrow('api.backup.driveNotEmpty');
});

it('charges competing pairs against the same free space even if one finishes during the other reading', async () => {
  const space = new BackupSpaceService({
    instanceSettings: { findUniqueOrThrow: async () => ({ backupReserveMiB: 10 }) },
    $queryRaw: async () => [
      { committedBytes: 0, temporaryBytes: 0, reservedBytes: 0, allowanceMiB: null, otherCommitmentsBytes: 0 },
    ],
  } as unknown as PrismaService);
  await space.initialize();
  const stats = { ...(await fs.statfs(root, { bigint: true })), frsize: 1024n ** 2n, bavail: 14n };
  const delayed = Promise.withResolvers<typeof stats>();
  using statfs = vi.spyOn(fs, 'statfs').mockResolvedValue(stats).mockReturnValueOnce(delayed.promise);
  const begin = (pair: Backup) =>
    receiveSnapshot(
      prisma,
      pair,
      'snapshot.begin',
      { sourceCreatedAt: new Date().toISOString() },
      Buffer.alloc(0),
      undefined,
      () => space.acquire(pair)
    );
  const other = { ...backup, id: randomUUID() };
  const waiting = begin(other);
  const id = await begin(backup);
  delayed.resolve(stats);
  await expect(waiting).rejects.toThrow('api.backup.lowSpace');
  await expect(fs.stat(join(root, 'storage', '_backups', other.id))).rejects.toMatchObject({ code: 'ENOENT' });
  await call('snapshot.status', { id });
  using _retry = await space.acquire(backup);
});

it.each(['before', 'after'])('recovers a restart %s the publication rename exactly once', async (when) => {
  await fs.writeFile(join(shelf, 'document'), 'safe');
  const rename = fs.rename;
  using interrupted = vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
    if (when === 'after') await rename(from, to);
    throw new Error('Interrupted');
  });
  await expect(run()).rejects.toThrow('Interrupted');
  const snapshot = backup.pendingPublication!;
  const id = snapshot.slice(-36);
  expect(backup.runCount).toBe(0);
  await recoverPublication(prisma, backup);
  await recoverPublication(prisma, backup);
  expect(backup.pendingPublication).toBeNull();
  const status = () => call('snapshot.status', { id });
  if (when === 'before') {
    expect(await status()).toBeNull();
    expect(await listSnapshots(backup)).toHaveLength(0);
    expect(backup.runCount).toBe(0);
    await run();
  } else {
    expect(await status()).toMatchObject({ snapshot, cleanupPending: true, stats: { totalSizeBytes: 4 } });
    expect(await call('snapshot.status', { id: randomUUID() })).toBeNull();
    await cleanupSnapshot(prisma, backup);
    expect(await status()).toMatchObject({ snapshot, cleanupPending: false });
  }
  expect(backup.runCount).toBe(1);
  expect(await listSnapshots(backup)).toHaveLength(1);
});

it('reports a published snapshot even if removing temporary parts fails', async () => {
  await fs.writeFile(join(shelf, 'document'), 'safe');
  const remove = fs.rmdir;
  using failure = vi.spyOn(fs, 'rmdir').mockImplementation(async (file) => {
    if (String(file).endsWith('.parts')) throw new Error('Storage busy');
    return remove(file);
  });
  expect(await publish()).toMatchObject({ cleanupPending: true, stats: { totalCount: 1, totalSizeBytes: 4 } });
  const [published] = await listSnapshots(backup);
  expect(await fs.readFile(join(snapshotDirectory(backup, published.id), 'files/one/document'), 'utf8')).toBe('safe');
  failure.mockRestore();
  expect(await cleanupSnapshot(prisma, backup)).toMatchObject({ runCount: 1, cleanupPending: false });
});

it('retains older content, links unchanged entries, and prunes only expired generations', async () => {
  await fs.mkdir(join(shelf, 'empty'));
  await seedFiles(shelf, { 'empty.txt': '', kept: 'ok', deleted: 'old', modified: 'before' });
  await seedFiles(root, { 'files/_trash/private': 'private' });
  const stats = await run();
  expect(stats.totalCount).toBe(4);
  expect(stats.totalSizeBytes).toBe(11);
  expect(transferred).toBe(11);
  const [first] = await listSnapshots(backup);
  await fs.unlink(join(shelf, 'deleted'));
  await fs.writeFile(join(shelf, 'modified'), 'change');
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

it('isolates truncated older stats while listing, restoring and taking another snapshot', async () => {
  const file = join(shelf, 'document');
  await fs.writeFile(file, 'older');
  const stats = await run();
  await fs.writeFile(file, 'newer');
  await run();
  const [latest, older] = await listSnapshots(backup);
  const metadata = join(snapshotDirectory(backup, older.id), 'stats.json');
  await fs.writeFile(metadata, '{"createdAt":');
  const { snapshots } = await browseSnapshots(restore, {});
  expect(snapshots).toMatchObject([
    { id: latest.id, createdAt: latest.sourceCreatedAt },
    { id: older.id, createdAt: null, damage: 'metadata', stats },
  ]);
  expect((await browseSnapshots(restore, { snapshot: older.id, path: 'files/one' })).entries).toHaveLength(1);
  const selection = { path: 'files/one/document', notes: 'merge' as const };
  for (const op of ['restore.entries', 'restore.chunk']) {
    await expect(restore(op, { snapshot: older.id, path: selection.path, offset: 0 })).rejects.toThrow(
      'api.backup.damaged'
    );
  }
  await fs.unlink(file);
  await expect(restoreBackup(prisma, restore, { ...selection, snapshot: older.id })).rejects.toThrow(
    'api.backup.damaged'
  );
  expect(await restoreBackup(prisma, restore, { ...selection, snapshot: latest.id })).toEqual({
    restored: 1,
    skipped: 0,
  });
  expect(await fs.readFile(file, 'utf8')).toBe('newer');
  backup.daily = 0;
  await run();
  expect(await fs.readFile(metadata, 'utf8')).toBe('{"createdAt":');
  expect((await listSnapshots(backup)).map(({ id }) => id)).toEqual([expect.any(String), older.id]);
});

it('uses an older valid manifest or transfers fresh data and never prunes damaged copies', async () => {
  await fs.writeFile(join(shelf, 'file'), 'content');
  await run();
  await run();
  const [latest, older] = await listSnapshots(backup);
  const manifest = (id: string) => join(snapshotDirectory(backup, id), 'manifest.ndjson');
  await fs.appendFile(manifest(latest.id), '{"path":');
  const { snapshots } = await browseSnapshots(restore, {});
  expect(snapshots[0]).toMatchObject({ id: latest.id, damage: 'manifest' });
  await expect(browseSnapshots(restore, { snapshot: latest.id })).rejects.toThrow();
  await expect(restoreBackup(prisma, restore, { snapshot: latest.id, path: '', notes: 'merge' })).rejects.toThrow();
  transferred = 0;
  await run();
  expect(transferred).toBe(0);
  const [newest] = await listSnapshots(backup);
  expect(await fs.stat(manifest(older.id))).toBeDefined();
  await fs.writeFile(manifest(newest.id), '');
  await fs.unlink(manifest(older.id));
  backup.daily = 0;
  await run();
  expect(transferred).toBe(7);
  const after = await browseSnapshots(restore, {});
  expect(after.snapshots).toHaveLength(4);
  expect(after.snapshots.slice(1).every((item) => item.damage === 'manifest')).toBe(true);
});

it('rebuilds damaged counters but never substitutes a receiver date or exposes an unknown directory', async () => {
  const file = join(shelf, 'document');
  await fs.writeFile(file, 'data');
  const stats = await run();
  const [copy] = await listSnapshots(backup);
  const directory = snapshotDirectory(backup, copy.id);
  const metadata = join(directory, 'stats.json');
  const original = JSON.parse(await fs.readFile(metadata, 'utf8'));
  await fs.writeFile(metadata, JSON.stringify({ ...original, stats: { ...stats, totalCount: -1 } }));
  expect((await browseSnapshots(restore, {})).snapshots).toEqual([
    { id: copy.id, createdAt: copy.sourceCreatedAt, damage: 'metadata', stats },
  ]);
  await fs.unlink(file);
  const selection = { snapshot: copy.id, path: 'files/one/document', notes: 'merge' as const };
  expect(await restoreBackup(prisma, restore, selection)).toEqual({ restored: 1, skipped: 0 });
  for (const bad of [{ sourceCreatedAt: '2026-02-31T12:00:00.000Z' }, { createdAt: '2000-01-01T00:00:00.000Z' }]) {
    await fs.writeFile(metadata, JSON.stringify({ ...original, ...bad }));
    await expect(restoreBackup(prisma, restore, selection)).rejects.toThrow('api.backup.damaged');
  }
  await fs.writeFile(metadata, JSON.stringify({ ...original, id: 'mismatched-id' }));
  expect((await browseSnapshots(restore, {})).snapshots).toEqual([{ id: null, createdAt: null, damage: 'identifier' }]);
  await expect(browseSnapshots(restore, { snapshot: copy.id })).rejects.toThrow('api.backup.damaged');
  await fs.unlink(metadata);
  await fs.mkdir(join(directory, '..', 'unrecognized-private-name'));
  expect((await browseSnapshots(restore, {})).snapshots).toEqual(
    expect.arrayContaining([
      { id: copy.id, createdAt: null, damage: 'metadata', stats },
      { id: null, createdAt: null, damage: 'identifier' },
    ])
  );
  await fs.rename(join(root, 'storage'), join(root, 'offline'));
  await expect(browseSnapshots(restore, {})).rejects.toThrow();
});

it('rejects invalid manifest rows and complete-line truncation before reusing data', async () => {
  await fs.writeFile(join(shelf, 'item'), 'data');
  await run();
  const [copy] = await listSnapshots(backup);
  const directory = snapshotDirectory(backup, copy.id);
  const file = join(directory, 'manifest.ndjson');
  const original = await fs.readFile(file, 'utf8');
  const lines = original.trimEnd().split('\n');
  await fs.writeFile(file, lines.slice(0, -1).join('\n') + '\n');
  expect((await listSnapshots(backup))[0].damage).toBe('manifest');
  // Snapshots written before manifest digests still need structural checks.
  const metadata = join(directory, 'stats.json');
  const saved = JSON.parse(await fs.readFile(metadata, 'utf8'));
  delete saved.manifestSha256;
  delete saved.format;
  delete saved.metadataSha256;
  delete saved.coverage;
  delete saved.categories;
  delete saved.sourceLabel;
  await fs.writeFile(metadata, JSON.stringify(saved));
  const row = JSON.parse(lines.pop()!);
  for (const bad of [{ size: -1 }, { sha256: 'bad' }, { path: 'files/../secret' }, { path: 'files/gone/item' }]) {
    await fs.writeFile(file, [...lines, JSON.stringify({ ...row, ...bad })].join('\n') + '\n');
    expect((await listSnapshots(backup))[0].damage).toBe('manifest');
  }
  await fs.writeFile(file, 'a'.repeat(512 * 1024));
  expect((await listSnapshots(backup))[0].damage).toBe('manifest');
  await fs.writeFile(file, original);
  expect((await listSnapshots(backup))[0].damage).toBeUndefined();
});

async function dropFirstChunk() {
  await expect(
    run(async <T>(op: string, meta: unknown, bytes?: Buffer) => {
      const result = await call<T>(op, meta, bytes);
      if (op === 'snapshot.write') throw new Error('Dropped response');
      return result;
    })
  ).rejects.toThrow('Dropped response');
}

it('starts from zero after a same-size revision change or a leftover link to a published file', async () => {
  const file = join(shelf, 'large');
  const data = Buffer.alloc(transferChunkSize + 13, 9);
  await fs.writeFile(file, data);
  await dropFirstChunk();
  await fs.writeFile(file, data.fill(7));
  await fs.utimes(file, 100, 100);
  transferred = 0;
  await run();
  expect(transferred).toBe(data.length);
  const [first] = await listSnapshots(backup);
  const published = join(snapshotDirectory(backup, first.id), 'files', 'one', 'large');
  const before = await fs.stat(published);

  await fs.writeFile(file, data.fill(5));
  await dropFirstChunk();
  const parts = join(root, 'storage', '_backups', backup.id, '.parts');
  const [key] = await fs.readdir(parts);
  await fs.unlink(join(parts, key));
  await fs.link(published, join(parts, key));
  transferred = 0;
  await run();
  expect(transferred).toBe(data.length);
  expect((await fs.stat(published)).mtimeMs).toBe(before.mtimeMs);
  expect((await fs.readFile(published)).equals(Buffer.alloc(data.length, 7))).toBe(true);
});

it('keeps progressing for days, renews idle staging during prefix checks and detects a real stall', async () => {
  let time = Date.now();
  using _clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
  const save = vi.fn(async () => {});
  const progress = new BackupProgress(new BackupQueue(1), new UploadLimit(0), new AbortController().signal, save);
  const refresh = vi.fn(() => progress.acknowledged());
  progress.keepAlive = refresh;
  for (let i = 0; i < 48 * 12; i++) {
    time += 5 * 60_000;
    expect(progress.stalled).toBe(false);
    await progress.advance(transferChunkSize);
  }
  expect(refresh).toHaveBeenCalledTimes(48 * 12);
  expect(progress.checkpoint.processedBytes).toBe(48 * 12 * transferChunkSize);
  time += stallInterval;
  expect(progress.stalled).toBe(true);
});

it('bounds concurrent disk work, promotes restores and drops canceled queue entries', async () => {
  const queue = new BackupQueue(2);
  const signal = new AbortController().signal;
  const canceled = new AbortController();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  const first = queue.run(signal, () => release.promise);
  const second = queue.run(signal, () => release.promise);
  const submit = (name: string, priority = false, token = signal) =>
    queue.run(token, async () => order.push(name), priority);
  const jobs = [submit('seed'), submit('daily'), submit('restore', true)];
  const stopped = submit('stopped', true, canceled.signal);
  canceled.abort();
  await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
  expect(order).toEqual([]);
  release.resolve();
  await Promise.all([first, second, ...jobs]);
  expect(order).toEqual(['restore', 'seed', 'daily']);
});

it('shares the upload budget between plans without holding it during a network request', async () => {
  const limit = new UploadLimit(1024);
  const signal = new AbortController().signal;
  expect(limit.chunkSize).toBe(1024);
  await limit.pace(1024, signal);
  const canceled = new AbortController();
  const waiting = limit.pace(1024, canceled.signal);
  canceled.abort();
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  await new UploadLimit(0).pace(transferChunkSize, signal);
});

it('discards a corrupt resumed prefix even when its size and source version still match', async () => {
  const data = Buffer.alloc(transferChunkSize + 13, 9);
  await fs.writeFile(join(shelf, 'movie.mp4'), data);
  await dropFirstChunk();
  const parts = join(root, 'storage', '_backups', backup.id, '.parts');
  const [key] = await fs.readdir(parts);
  await fs.writeFile(join(parts, key), Buffer.alloc(transferChunkSize, 7));
  await expect(run()).rejects.toThrow('api.file.verificationFailed');
  expect(await listSnapshots(backup)).toEqual([]);
  expect(await fs.readdir(parts)).toEqual([]);
  transferred = 0;
  await run();
  expect(transferred).toBe(data.length);
});

it('resumes interrupted chunks and never publishes bytes that fail verification', async () => {
  const data = Buffer.alloc(transferChunkSize + 13, 9);
  await fs.writeFile(join(shelf, 'large'), data);
  await dropFirstChunk();
  expect(await listSnapshots(backup)).toEqual([]);
  expect(transferred).toBe(transferChunkSize);
  await run();
  expect(transferred).toBe(data.length);
  const [saved] = await listSnapshots(backup);
  expect(data.equals(await fs.readFile(join(snapshotDirectory(backup, saved.id), 'files', 'one', 'large')))).toBe(true);
  await fs.writeFile(join(shelf, 'extra'), 'added');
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
  await seedFiles(root, {
    'notes/manifest.json': '{}',
    'notes/data/one.json': '{}',
    'storage/_uploads/private': 'private',
    'storage/.DS_Store': 'ignored',
    'storage/gallery/photo': 'jpg',
  });
  await Promise.all(Array.from({ length: 130 }, (_, i) => fs.writeFile(join(shelf, 'ż-' + i), 'a')));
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
  await fs.writeFile(join(shelf, 'data'), 'content');
  await run();
  const [saved] = await listSnapshots(backup);
  for (const traversal of ['files/../stats.json', 'files/one/..\\..', 'photos/_backups', 'files//path']) {
    expect(() => snapshotPath(root, traversal)).toThrow('api.filesInvalidPath');
  }
  await fs.link(join(shelf, 'data'), join(shelf, 'extra'));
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
  await fs.writeFile(join(shelf, 'file'), 'original');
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

it('holds repeated publications by receiver time through the exact expiry, independent of source time', async () => {
  backup = { ...backup, daily: 0, holdDays: 1 };
  await fs.writeFile(join(shelf, 'document'), 'safe');
  const start = Date.now();
  using clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  for (const year of [2000, 2099, 2025]) {
    await run(async (op, data, bytes) =>
      call(
        op,
        op === 'snapshot.begin' ? { ...(data as object), sourceCreatedAt: new Date(year, 0).toISOString() } : data,
        bytes
      )
    );
  }
  const history = await listSnapshots(backup);
  expect(history).toHaveLength(3);
  clock.mockReturnValue(start + 86_400_000);
  await run();
  expect((await listSnapshots(backup)).slice(1)).toEqual(history.slice(0, 2));
});

it('skips expiry when a cleanup retry is frozen or its publication is gone', async () => {
  await run();
  await run();
  const history = await listSnapshots(backup);
  const retry = { ...backup, daily: 0, cleanupPending: true };
  await cleanupSnapshot(prisma, { ...retry, frozen: true });
  expect(await listSnapshots(backup)).toEqual(history);
  await cleanupSnapshot(prisma, { ...retry, lastPublication: null });
  expect(await listSnapshots(backup)).toEqual(history);
  await cleanupSnapshot(prisma, retry);
  expect(await listSnapshots(backup)).toEqual(history.slice(0, 1));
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
  const both = snapshots.flatMap((item) => [item, { ...item, id: item.id + '-full', coverage: 'complete' as const }]);
  expect(
    expiredSnapshots(both, policy)
      .map((item) => item.id)
      .sort()
  ).toEqual(['01-01', '01-01-full', '03-10', '03-10-full']);
});
