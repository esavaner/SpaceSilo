import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { expectJson, httpRequest, setupAccounts, startCore } from '../fixtures/core';
import { incomingBackup } from '../fixtures/backup-pair';

it('resumes only the confirmed local deletion and keeps unavailable storage, other pairs and live files safe', async () => {
  const { apiUrl, prisma, tempDir } = await startCore();
  const { owner, token, userId } = await setupAccounts(apiUrl, 'admin');
  const storage = join(tempDir, 'storage');
  const live = join(storage, 'personal-admin', 'live.jpg');
  await fs.writeFile(live, 'original');
  const create = (id: string, unlinked: boolean) => incomingBackup(prisma, userId, id, unlinked);
  const old = await create('retained', false);
  const url = apiUrl + '/backups/' + old.id;
  const browse = (body = {}, status = 201) =>
    expectJson(status, httpRequest(url + '/browse', { method: 'POST', token: owner, body }));
  const remove = (path: string, revision: string, status = 200, auth = token) =>
    expectJson(status, httpRequest(url + path, { method: 'DELETE', token: auth, body: { revision } }));
  const dir = join(storage, '_backups', old.id);
  const snapshot = '2026-03-02T03-04-05.000Z-' + randomUUID();
  const path = '/snapshots/' + snapshot;
  const pin = (path: string, status: number, pinned = true) =>
    expectJson(status, httpRequest(url + path, { method: 'PATCH', token, body: { pinned } }));
  await pin('/snapshots/.pending', 400);
  await pin(path, 404);
  const copy = join(dir, snapshot);
  await fs.mkdir(copy, { recursive: true });
  await fs.writeFile(join(copy, 'broken'), 'damaged');
  const { revision } = await browse();
  await remove('/retained', revision, 409);
  await remove('/snapshots/all', revision, 400);
  await remove('/snapshots/.pending', revision, 400);
  await prisma.user.update({ where: { id: userId }, data: { role: 'user' } });
  await pin(path, 401);
  for (const [suffix, method] of [
    ['/hold', 'PATCH'],
    ['/hold/preview', 'POST'],
  ])
    await expectJson(401, httpRequest(url + suffix, { method, token, body: { holdDays: 1 } }));
  await remove(path, revision, 401);
  expect(existsSync(copy)).toBe(true);

  // Only the destination unlinks. The source never needs to respond.
  await expectJson(200, httpRequest(url, { method: 'DELETE', token: owner }));
  const retained = await browse();
  await remove('/retained', retained.revision, 401);
  await prisma.user.update({ where: { id: userId }, data: { role: 'admin' } });
  await prisma.backup.update({ where: { id: old.id }, data: { frozen: true, holdDays: 1 } });
  for (const suffix of [path, '/retained'])
    expect(await remove(suffix, retained.revision, 409)).toMatchObject({ message: 'api.backup.frozen' });
  await expectJson(409, httpRequest(url + '/hold', { method: 'PATCH', token, body: { holdDays: 0 } }));
  await prisma.backup.update({ where: { id: old.id }, data: { frozen: false, holdDays: 0 } });
  await remove(path, revision, 409);

  // Corruption or a missing folder must not hide a pin or make it impossible to release.
  await pin(path, 200);
  await fs.writeFile(join(copy, 'stats.json'), JSON.stringify({ id: 'mismatch' }));
  expect((await browse()).snapshots).toMatchObject([{ id: snapshot, damage: 'identifier', pinned: true }]);
  await fs.rename(copy, join(dir, '.offline'));
  expect((await browse()).snapshots).toMatchObject([{ id: snapshot, damage: 'manifest', pinned: true }]);
  expect(await remove('/retained', retained.revision, 409)).toMatchObject({ message: 'api.backup.pinned' });
  await pin(path, 200, false);
  await fs.rename(join(dir, '.offline'), copy);
  await fs.unlink(join(copy, 'stats.json'));

  const current = await create('current', false);
  const other = join(storage, '_backups', current.id);
  await fs.mkdir(other);
  await fs.writeFile(join(other, 'keep'), 'new pair');

  // Fail after the last file has gone but before the directory can be removed.
  const rmdir = fs.rmdir;
  using interrupted = vi.spyOn(fs, 'rmdir').mockImplementation(async (name) => {
    if (String(name).endsWith(snapshot)) throw new Error('disk offline');
    return rmdir(name);
  });
  expect(await remove(path, retained.revision, 503)).toMatchObject({ message: 'api.backup.cleanupFailed' });
  interrupted.mockRestore();
  expect(await fs.readdir(copy)).toEqual([]);
  expect(await browse()).toMatchObject({ snapshots: [], pendingDeletion: snapshot });
  await pin(path, 409);
  await browse({ snapshot }, 404);
  await remove('/retained', retained.revision, 409);
  await remove(path, retained.revision);
  expect(existsSync(copy)).toBe(false);
  expect(await browse()).toMatchObject({ pendingDeletion: null });

  for (const name of ['.parts', '.pending', '.removing', 'damaged']) {
    await fs.mkdir(join(dir, name));
    await fs.writeFile(join(dir, name, 'partial'), 'leftover');
  }
  await fs.writeFile(join(dir, 'temp'), 'temporary');
  await fs.symlink(other, join(dir, '.pending', 'outside'), 'junction');
  await fs.link(live, join(dir, '.parts', 'shared'));
  await remove('/retained', retained.revision, 409);
  const confirmed = await browse();
  const clear = (status = 200) => remove('/retained', confirmed.revision, status);
  const offline = join(tempDir, 'offline');
  await fs.rename(storage, offline);
  await clear(503);
  expect(existsSync(storage)).toBe(false);
  await fs.rename(offline, storage);
  expect(existsSync(dir)).toBe(true);
  const record = () => prisma.backup.findUnique({ where: { id: old.id } });
  expect(await record()).toMatchObject({ pendingDeletion: null });
  using _interruption = vi.spyOn(prisma.backup, 'delete').mockRejectedValueOnce(new Error('interrupted'));
  await clear(503);
  expect(existsSync(dir)).toBe(false);
  expect(await record()).toMatchObject({ pendingDeletion: 'all' });
  await clear();
  await clear();
  expect(await record()).toBeNull();
  expect(await fs.readFile(live, 'utf8')).toBe('original');
  expect(await fs.readFile(join(other, 'keep'), 'utf8')).toBe('new pair');
  expect(await prisma.backup.count()).toBe(1);

  for (const id of ['empty', 'missing']) {
    await create(id, true);
    if (id === 'empty') await fs.mkdir(join(storage, '_backups', id));
    const base = apiUrl + '/backups/' + id;
    const { revision } = await expectJson(201, httpRequest(base + '/browse', { token, method: 'POST', body: {} }));
    await expectJson(200, httpRequest(base + '/retained', { token, method: 'DELETE', body: { revision } }));
  }
  expect(await prisma.backup.count()).toBe(1);
}, 120_000);
