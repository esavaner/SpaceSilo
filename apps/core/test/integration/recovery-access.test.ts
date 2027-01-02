import { expect, it } from 'vitest';
import { join } from 'node:path';
import { setupRecovery } from '../fixtures/recovery';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { expectStatus, httpRequest } from '../fixtures/core';
it('checks authorization, capacity, busy and nonempty targets, and rejects damaged payloads from retained copies', async () => {
  const {
    target,
    source,
    destination,
    request,
    selection,
    id,
    approval,
    approve,
    point,
    large,
    remote,
    removeSnapshot,
  } = await setupRecovery();
  await request('approve', approval, 401, '');
  await request('peer', {}, 403, '');
  await expectStatus(403, httpRequest(source.base + '/api/recovery', { token: source.token }));
  await expectStatus(
    409,
    httpRequest(source.base + '/api/recovery/prepare', { token: source.owner, body: selection, method: 'POST' })
  );
  await target.post('prepare', selection, 409);
  await destination.send(remote, undefined, 'DELETE');
  const { backupId, snapshot, revision } = point;
  const details = await request('details', { backupId, snapshot, revision, offset: 0 });
  expect(details).toEqual({
    users: expect.arrayContaining(['Owner', 'admin@example.test']),
    shelves: ['Personal', 'Personal'],
  });
  const key = await approve();
  await request('approve', { ...approval, replacement: 'Other' }, 403);
  await target.command('busy');
  expect(await target.post(id + '/start', key, 409)).toMatchObject({ message: 'api.backupsAlreadyRunning' });
  await target.command('idle');
  const foreign = join(target.files, 'untracked');
  await writeFile(foreign, 'existing');
  await target.post(id + '/start', key, 409);
  expect(await readFile(foreign, 'utf8')).toBe('existing');
  await unlink(foreign);
  await target.command('lowSpace');
  expect(await target.post(id + '/start', key, 503)).toMatchObject({ message: 'api.backup.lowSpace' });
  await target.command('freeSpace');
  await writeFile(large(point.snapshot), Buffer.alloc(5 * 1024 * 1024));
  await target.post(id + '/start', key);
  await target.wait('api.file.verificationFailed');
  await removeSnapshot(point.snapshot, 409);
  expect((await readdir(target.files)).some((name) => name.startsWith('personal-admin'))).toBe(false);
  const unexpected = join(target.files, '_recovery-' + id, 'unrelated');
  await writeFile(unexpected, 'preserve');
  await target.post(id + '/cancel');
  await target.wait('api.backup.cleanupFailed');
  expect(await readFile(unexpected, 'utf8')).toBe('preserve');
  await removeSnapshot(point.snapshot, 409);
  await unlink(unexpected);
  await target.post(id + '/retry');
  await target.wait(null);
  await removeSnapshot(point.snapshot, 200, { confirmLastComplete: true });
}, 60000);
