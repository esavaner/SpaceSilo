import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { transferChunkSize, type DriveStatus, type RecoveryPoint } from '@repo/shared/common';
import { DriveMount, type MountedDrive } from '#build/common/drive-mount';
import { snapshotDate } from '#build/common/backup-snapshot-store';
import {
  createMember,
  credentials,
  expectJson,
  expectStatus,
  httpRequest,
  setupOwner,
  sha256,
  startCore,
} from '../fixtures/core';
import { replacement } from '../fixtures/recovery';
import { seedFiles } from '../fixtures/storage';

async function inventory(root: string) {
  return Promise.all(
    (await fs.readdir(root, { recursive: true })).sort().map(async (path) => {
      const file = join(root, path);
      const stat = await fs.lstat(file, { bigint: true });
      return [path, stat.ino, stat.mtimeNs, stat.nlink, stat.isFile() && sha256(await fs.readFile(file))];
    })
  );
}

it('resumes on the registered disk and recovers either date after losing the source', async () => {
  await using temp = await fs.mkdtempDisposable(join(tmpdir(), 'stowfinch-drive-'));
  const root = join(temp.path, 'disk');
  await fs.mkdir(root);
  const source = await startCore();
  const { accessToken: token, user } = await setupOwner(source.apiUrl);
  const admin = await createMember(source.apiUrl, token, 'admin');
  const { id: shelf } = await source.prisma.shelf.findFirstOrThrow({ where: { ownerId: user.id } });
  const files = join(source.tempDir, 'files', shelf);
  const unchanged = Buffer.alloc(transferChunkSize + 128, 7);
  const photo = Buffer.alloc(256 * 1024, 8);
  const gallery = join(source.tempDir, 'storage', shelf, 'trip');
  await seedFiles(gallery, { 'view.jpg': photo, 'view.jpg.xmp': 'sidecar' });
  await seedFiles(files, { 'fixed.bin': unchanged, 'change.txt': 'first' });
  await seedFiles(join(source.tempDir, 'storage'), { '_backups/received/secret': 'excluded' });
  const request = (path: string, body?: object, actor = token) =>
    httpRequest(source.apiUrl + path, { token: actor, method: body ? 'POST' : 'GET', body });
  const status = (): Promise<DriveStatus> => expectJson(200, request('/drive'));
  const preview = () => expectJson(201, request('/drive/preview', {}));
  const run = (revision: string) => expectStatus(204, request('/drive/run', { revision }));
  const finished = async () => {
    await vi.waitFor(async () => expect((await status()).state).not.toBe('running'), { timeout: 10000 });
    return status();
  };
  const disk = source.app.get(DriveMount);
  const mount: MountedDrive = { root, mode: 'rw', instance: 'one', check: async () => {}, syncRoot: async () => {} };
  const open = vi.spyOn(disk, 'open').mockResolvedValue(mount);
  const sync = vi.spyOn(disk, 'syncDirectory').mockResolvedValue(undefined);
  await expectStatus(403, request('/drive', undefined, admin.accessToken));
  await expectStatus(403, request('/recovery/drive/dates', undefined, admin.accessToken));
  const blank = await status();
  expect(blank.state).toBe('new');
  expect(await fs.readdir(root)).toEqual([]);
  mount.instance = 'swapped';
  await expectStatus(409, request('/drive/register', { revision: blank.revision }));
  expect(await fs.readdir(root)).toEqual([]);
  mount.instance = 'one';
  const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOTSUP' }));
  await expectStatus(409, request('/drive/register', { revision: blank.revision }));
  link.mockRestore();
  expect(await fs.readdir(root)).toEqual([]);
  await expectStatus(204, request('/drive/register', { revision: blank.revision }));
  const archive = join(root, '.stowfinch');
  const dates = async () => (await fs.readdir(archive)).filter(snapshotDate).sort();
  expect(await dates()).toEqual([]);
  const first = await preview();
  expect(first.previous).toBeNull();
  expect(first.newBytes).toBeGreaterThan(unchanged.length);
  expect(first).toMatchObject({ skippedGalleryFiles: 2, reusedBytes: 0 });
  expect(first.libraryBytes).toBeLessThan(first.newBytes);
  expect(first.newBytes).toBeLessThan(unchanged.length + photo.length);
  mount.mode = 'ro';
  await expectStatus(409, request('/drive/run', { revision: first.revision }));
  mount.mode = 'rw';
  await expectStatus(409, request('/recovery/drive/dates'));
  const wrong = join(temp.path, 'wrong');
  await fs.mkdir(wrong);
  open.mockResolvedValueOnce({ ...mount, root: wrong, instance: 'wrong' });
  await expectStatus(409, request('/drive/run', { revision: first.revision }));
  expect(await fs.readdir(wrong)).toEqual([]);
  const space = vi.spyOn(fs, 'statfs').mockResolvedValueOnce({ bavail: 0n, bsize: 4096n } as never);
  await expectStatus(503, request('/drive/run', { revision: first.revision }));
  space.mockRestore();

  const append = fs.appendFile;
  let disconnected = false;
  const writes = vi.spyOn(fs, 'appendFile').mockImplementation(async (file, data, ...options) => {
    if (disconnected) throw Object.assign(new Error(), { code: 'EIO' });
    await append(file, data, ...options);
    if (Buffer.isBuffer(data) && data.length === transferChunkSize) disconnected = true;
  });
  await run(first.revision);
  expect((await finished()).error).toBeTruthy();
  expect(disconnected).toBe(true);
  expect(await dates()).toEqual([]);
  writes.mockRestore();
  mount.instance = 'reattached';
  await expectStatus(409, request('/drive/run', { revision: first.revision }));
  const resumed = vi.spyOn(fs, 'appendFile');
  const retry = await preview();
  expect(retry.newBytes).toBeLessThan(unchanged.length);
  await run(retry.revision);
  const saved = await finished();
  expect(saved.error).toBeNull();
  expect(resumed.mock.calls.some(([, bytes]) => Buffer.isBuffer(bytes) && bytes.length === transferChunkSize)).toBe(
    false
  );
  resumed.mockRestore();
  const [a] = await dates();
  expect(saved.lastSaved).toBe(snapshotDate(a));
  expect(sync).toHaveBeenCalledWith(archive);
  expect(await fs.readFile(join(archive, a, 'manifest.ndjson'), 'utf8')).not.toMatch(/_backups|view\.jpg/);
  expect(await fs.readdir(archive)).not.toContain('.parts');
  expect((await fs.stat(join(archive, a, 'files', shelf, 'fixed.bin'))).nlink).toBe(1);
  // Simulate an older run that left a second name for the saved file.
  const parts = join(archive, '.parts');
  await fs.mkdir(parts);
  await fs.link(join(archive, a, 'files', shelf, 'fixed.bin'), join(parts, 'old-link'));
  await expectStatus(201, request('/gallery/scan', { mode: 'index' }));
  await vi.waitFor(async () => {
    expect(await expectJson(200, request('/gallery/scan/status'))).toMatchObject({ status: 'completed' });
  });
  await seedFiles(gallery, { 'unscanned.jpg': 'later' });
  await fs.writeFile(join(files, 'change.txt'), 'second');
  const full = await preview();
  expect(full).toMatchObject({ skippedGalleryFiles: 1, reusedBytes: unchanged.length });
  expect(full.newBytes).toBeGreaterThan(photo.length);
  expect(full.libraryBytes).toBeGreaterThan(unchanged.length + photo.length);
  const quota = vi.spyOn(disk, 'syncDirectory').mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOSPC' }));
  await run(full.revision);
  expect(await finished()).toMatchObject({ error: 'api.backup.lowSpace', lastSaved: saved.lastSaved });
  expect(await dates()).toEqual([a]);
  expect(await fs.readFile(join(archive, a, 'files', shelf, 'change.txt'), 'utf8')).toBe('first');
  quota.mockResolvedValue(undefined);
  await fs.writeFile(join(files, 'change.txt'), 'second version');
  const second = await preview();
  expect(second.previous).toBe(saved.lastSaved);
  expect(second.newBytes).toBeLessThan(unchanged.length);
  await run(second.revision);
  expect((await finished()).error).toBeNull();
  const [, b] = await dates();
  const photos = join(archive, b, 'photos', shelf, 'trip');
  expect((await fs.readdir(photos)).sort()).toEqual(['view.jpg', 'view.jpg.xmp']);
  expect(sha256(await fs.readFile(join(photos, 'view.jpg')))).toBe(sha256(photo));
  expect(await fs.readFile(join(photos, 'view.jpg.xmp'), 'utf8')).toBe('sidecar');
  const path = (date: string, name: string) => join(archive, date, 'files', shelf, name);
  const inode = async (date: string, name: string) => (await fs.stat(path(date, name), { bigint: true })).ino;
  expect(await inode(a, 'fixed.bin')).toBe(await inode(b, 'fixed.bin'));
  expect((await fs.stat(path(b, 'fixed.bin'))).nlink).toBe(2);
  expect(await inode(a, 'change.txt')).not.toBe(await inode(b, 'change.txt'));
  expect(await fs.readdir(parts)).not.toContain('old-link');
  const next = await preview();
  expect(next.reusedBytes).toBeGreaterThan(unchanged.length + photo.length);
  expect(next.newBytes).toBeLessThan(photo.length);
  const plan = await expectJson(201, request('/drive/cleanup-preview', {}));
  // The abandoned version of change.txt still needs explicit cleanup.
  expect(plan.unfinished).toBe(true);
  expect(plan.dates).toEqual([snapshotDate(a)]);
  await expectStatus(409, request('/drive/cleanup', { revision: first.revision }));
  expect(await dates()).toEqual([a, b]);
  await source.destroy();

  await seedFiles(archive, { '.pending/stats.json': 'unfinished' });
  const before = await inventory(root);
  for (const [snapshot, expected] of [
    [a, 'first'],
    [b, 'second version'],
  ]) {
    const dir = join(temp.path, expected);
    await fs.mkdir(dir);
    const target = await replacement(dir, { ...credentials('fresh'), name: 'Fresh', serverName: 'Fresh' }, root);
    const points: RecoveryPoint[] = await expectJson(200, target.get('/recovery/drive/dates'));
    expect(points.map((point) => point.snapshot)).toEqual([b, a]);
    const { backupId, revision } = points.find((point) => point.snapshot === snapshot)!;
    const selection = { backupId, revision, snapshot };
    await target.post('drive/start', { ...selection, snapshot: '../.pending' }, 409);
    expect((await target.post('drive/details', { ...selection, offset: 0 })).users).toContain('Owner');
    await target.post('drive/start', selection);
    const staged = await target.wait('staged');
    expect(staged.review).toMatchObject({ originalOwner: 'owner@example.test', setupOwner: 'fresh@example.test' });
    await target.post(staged.id + '/import');
    await target.wait('complete');
    const personal = await target.db.shelf.findFirstOrThrow({ where: { owner: { role: 'owner' } } });
    const home = join(target.files, personal.id);
    expect(await target.db.mediaFile.count()).toBe(snapshot === a ? 0 : 2);
    expect(await fs.readFile(join(home, 'change.txt'), 'utf8')).toBe(expected);
    expect(sha256(await fs.readFile(join(home, 'fixed.bin')))).toBe(sha256(unchanged));
    expect(await target.db.backupDrive.count()).toBe(0);
    expect(await inventory(root)).toEqual(before);
  }
}, 60000);
