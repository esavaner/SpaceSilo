import type { Backup } from '@repo/shared/server';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { countFile, emptyStats } from '../src/common/backup-manifest';
import type { BackupCall } from '../src/common/backup-peer';
import {
  browseSnapshots,
  cleanupInterruptedRestores,
  receiveRestore,
  restoreBackup,
} from '../src/common/backup-restore';
import { storageFixture } from './storage-fixture';
import type { PrismaService } from '../src/common/prisma.service';

const backup = { id: 'pair1' } as Backup;
const snapshot = '2026-01-02T03-04-05.000Z-00000000-0000-0000-0000-000000000001';
const date = new Date('2026-01-02T03:04:05.000Z');
const dto = { snapshot, path: '', notes: 'merge' as const };
let root: string;
let files: string;
let photos: string;
let directory: string;
let stats: ReturnType<typeof emptyStats>;
const call: BackupCall = <T>(op: string, data: unknown) => receiveRestore(backup, op, data) as Promise<T>;
const shelf = vi.fn(async ({ where }) =>
  where.id === 'shelf' && where.deletedAt === null && where.createdAt.lte.getTime() === date.getTime()
    ? { id: where.id }
    : null
);
const prisma = { shelf: { findFirst: shelf } } as unknown as PrismaService;

beforeEach(({ onTestFinished }) => {
  const fixture = storageFixture();
  onTestFinished(fixture.remove);
  ({ root, files, storage: photos } = fixture);
  directory = join(photos, '_backups', backup.id, snapshot);
  fs.mkdirSync(directory, { recursive: true });
  stats = emptyStats();
});

function entry(path: string, contents: string | Buffer | null = null) {
  const size = contents === null ? 0 : Buffer.byteLength(contents);
  const sha256 = contents === null ? null : createHash('sha256').update(contents).digest('hex');
  const location = join(directory, path);
  if (!fs.existsSync(dirname(location))) entry(path.slice(0, path.lastIndexOf('/')));
  fs.mkdirSync(contents === null ? location : dirname(location), { recursive: true });
  if (contents !== null) fs.writeFileSync(location, contents);
  const row = {
    path,
    size,
    sha256,
    version: 'a'.repeat(64),
    mtimeMs: date.getTime(),
    stored: sha256 ? 'private' : undefined,
  };
  if (sha256) countFile(stats, row);
  fs.writeFileSync(join(directory, 'stats.json'), JSON.stringify({ sourceCreatedAt: date, createdAt: date, stats }));
  fs.appendFileSync(join(directory, 'manifest.ndjson'), JSON.stringify(row) + '\n');
  return location;
}

it('cleans abandoned restore files only in private staging on existing mounts', async () => {
  await cleanupInterruptedRestores();
  expect(fs.existsSync(files)).toBe(false);
  expect(fs.existsSync(join(photos, '_uploads'))).toBe(false);
  const scratch = () => '.stowfinch-restore-' + randomUUID() + '.part';
  const partial = scratch();
  const unrelated = ['upload-123', 'transfer-123', '.stowfinch-restore-malformed.part', scratch()];
  for (const storage of [files, photos]) {
    const uploads = join(storage, '_uploads');
    fs.mkdirSync(uploads, { recursive: true });
    fs.writeFileSync(join(storage, partial), 'outside staging');
    fs.writeFileSync(join(uploads, partial), 'interrupted');
    for (const name of unrelated.slice(0, 3)) fs.writeFileSync(join(uploads, name), 'unrelated');
    fs.mkdirSync(join(uploads, unrelated[3]));
  }
  await cleanupInterruptedRestores();
  for (const storage of [files, photos]) {
    expect(fs.readdirSync(join(storage, '_uploads')).sort()).toEqual([...unrelated].sort());
    expect(fs.readFileSync(join(storage, partial), 'utf8')).toBe('outside staging');
  }
});

it('pages a selected directory across variable-width names and hides internal metadata', async () => {
  entry('files');
  entry('files/shelf');
  for (let i = 0; i < 102; i++) entry('files/shelf/Łąka ' + String(i).padStart(3, '0'));
  entry('files/shelf/Łąka 101/leaf', 'data');
  entry('notes');
  entry('notes/data');
  entry('notes/manifest.json', '{}');
  expect(await browseSnapshots(call, {})).toEqual({
    snapshots: [{ id: snapshot, createdAt: date.toISOString() }],
    entries: [],
  });
  expect((await browseSnapshots(call, { snapshot, path: 'notes' })).entries).toEqual([
    { name: 'data', directory: true, size: 0 },
  ]);
  const first = await browseSnapshots(call, { snapshot, path: 'files/shelf' });
  expect(first.entries).toHaveLength(100);
  expect(first.nextOffset).toBeGreaterThan(100);
  const last = await browseSnapshots(call, { snapshot, path: 'files/shelf', offset: first.nextOffset });
  expect(last.entries.map(({ name }) => name)).toEqual(['Łąka 100', 'Łąka 101']);
  expect(last.nextOffset).toBeUndefined();
});

it('restores selected files, empty folders and large hard-linked originals without overwriting live files', async () => {
  const contents = Buffer.alloc(4 * 1024 * 1024 + 53, 12);
  entry('files');
  entry('files/gone/secret', 'skip');
  entry('files/shelf');
  entry('files/shelf/empty');
  entry('files/shelf/live', 'old');
  entry('files/shelf/missing', '');
  const photo = entry('photos/shelf/photo.jpg', contents);
  fs.linkSync(photo, join(directory, 'previous'));
  const published = vi.fn();
  expect(await restoreBackup(prisma, call, { ...dto, path: 'files/shelf/live' }, published)).toEqual({
    restored: 1,
    skipped: 0,
  });
  expect(fs.existsSync(join(files, 'shelf', 'missing'))).toBe(false);
  fs.writeFileSync(join(files, 'shelf', 'live'), 'new');
  expect(await restoreBackup(prisma, call, dto, published)).toEqual({ restored: 2, skipped: 2 });
  expect(fs.readFileSync(join(files, 'shelf', 'live'), 'utf8')).toBe('new');
  expect(fs.statSync(join(files, 'shelf', 'empty')).isDirectory()).toBe(true);
  expect(fs.statSync(join(files, 'shelf', 'missing')).size).toBe(0);
  expect(fs.existsSync(join(files, 'gone'))).toBe(false);
  expect(fs.readFileSync(join(photos, 'shelf', 'photo.jpg')).equals(contents)).toBe(true);
  expect(fs.statSync(join(photos, 'shelf', 'photo.jpg')).mtimeMs).toBe(date.getTime());
  expect(published).toHaveBeenLastCalledWith('photos', 'shelf', contents.length);
  expect(published).toHaveBeenCalledTimes(3);
});

it('discards corrupt staging, keeps verified files, and handles a racing writer on retry', async () => {
  entry('files/shelf/one', 'one');
  const broken = entry('files/shelf/two', 'two');
  fs.writeFileSync(broken, 'bad');
  await expect(restoreBackup(prisma, call, dto)).rejects.toThrow('api.file.verificationFailed');
  const target = join(files, 'shelf', 'two');
  expect(fs.existsSync(target)).toBe(false);
  expect(fs.readdirSync(join(files, '_uploads'))).toEqual([]);
  expect(fs.readFileSync(join(files, 'shelf', 'one'), 'utf8')).toBe('one');
  fs.writeFileSync(broken, 'two');
  const race: BackupCall = (op, data) => {
    if (op === 'restore.chunk') fs.writeFileSync(target, 'race');
    return call(op, data);
  };
  expect(await restoreBackup(prisma, race, dto)).toEqual({ restored: 0, skipped: 2 });
  expect(fs.readFileSync(target, 'utf8')).toBe('race');
  expect(fs.readdirSync(join(files, '_uploads'))).toEqual([]);
});

it('rejects hostile paths, out-of-selection entries, and symlinks on either end', async () => {
  for (const path of [
    'photos/_backups/secret',
    'files/../other',
    'files/shelf/../notes',
    'files/shelf/%252e%252e',
    'notes/manifest.json',
  ]) {
    await expect(receiveRestore(backup, 'restore.chunk', { snapshot, path, offset: 0 })).rejects.toThrow(
      'api.filesInvalidPath'
    );
  }
  const location = entry('files/shelf/item/data', 'hello');
  const peer: BackupCall = async <T>(op: string, data: unknown) => {
    if (op === 'restore.entries') return { entries: [{ path: 'files/shelf/other', sha256: null, size: 0 }] } as T;
    return call<T>(op, data);
  };
  await expect(restoreBackup(prisma, peer, { ...dto, path: 'files/shelf/item' })).rejects.toThrow(
    'api.file.verificationFailed'
  );
  expect(fs.existsSync(files)).toBe(false);

  fs.mkdirSync(join(files, 'shelf'), { recursive: true });
  fs.symlinkSync(root, join(files, 'shelf', 'item'), 'junction');
  await expect(restoreBackup(prisma, call, dto)).rejects.toThrow('api.filesInvalidPath');
  expect(fs.existsSync(join(root, 'data'))).toBe(false);
  fs.rmSync(dirname(location), { recursive: true });
  fs.writeFileSync(join(root, 'data'), 'secret');
  fs.symlinkSync(root, dirname(location), 'junction');
  await expect(
    receiveRestore(backup, 'restore.chunk', { snapshot, path: 'files/shelf/item/data', offset: 0 })
  ).rejects.toThrow('api.filesInvalidPath');
});

it('rejects a validly hashed note whose identifier differs from the selected JSON file', async () => {
  const note = {
    id: 'other',
    ownerId: 'owner',
    shelfId: 'shelf',
    title: null,
    content: 'text',
    color: null,
    pinned: true,
    createdAt: date,
    updatedAt: date,
  };
  entry('notes/data/id.json', JSON.stringify(note));
  await expect(restoreBackup(prisma, call, { ...dto, notes: 'replace' })).rejects.toThrow(
    'api.file.verificationFailed'
  );
  expect(fs.readdirSync(join(files, '_uploads'))).toEqual([]);
});
