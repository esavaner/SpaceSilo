import { readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { expectStatus, sha256 } from '../fixtures/core';
import { setupRecovery } from '../fixtures/recovery';

it('rejects collisions and damaged staged bytes without adopting or deleting foreign data', async () => {
  const { target, id, approve, point, removeSnapshot } = await setupRecovery();
  await target.post(id + '/start', await approve());
  await target.wait('staged');
  const other = join(target.files, 'personal-admin');
  await writeFile(other, 'unrelated');
  // Stop after mkdir, before persisting its identity.
  await target.db
    .$executeRaw`ALTER TABLE "RecoveryPart" ADD CONSTRAINT interrupt CHECK ("path" <> 'files/personal-admin' OR identity = '')`;
  await target.post(id + '/import');
  expect((await target.wait('api.backup.importFailed')).failedPath).toBe('files/personal-admin');
  await target.db.$executeRaw`ALTER TABLE "RecoveryPart" DROP CONSTRAINT interrupt`;
  await target.post(id + '/retry');
  expect((await target.wait('api.backup.importCollision')).failedPath).toBe('files/personal-admin');
  expect(await readFile(other, 'utf8')).toBe('unrelated');
  await unlink(other);
  const path = 'photos/personal-admin/example.jpg';
  await writeFile(join(target.gallery, '_recovery-' + id, sha256(path)), 'corrupt');
  await target.post(id + '/retry');
  expect((await target.wait('api.file.verificationFailed')).failedPath).toBe(path);
  await removeSnapshot(point.snapshot, 409);
  await expectStatus(409, target.get('/notes'));
  const foreign = join(other, 'unrelated');
  await rmdir(join(target.files, '_recovery-' + id));
  await writeFile(foreign, 'keep');
  await target.post(id + '/cancel');
  await target.wait('api.backup.cleanupFailed');
  expect(await readFile(foreign, 'utf8')).toBe('keep');
  await removeSnapshot(point.snapshot, 409);
  await unlink(foreign);
  await target.post(id + '/retry');
  await target.wait(null);
  expect(await target.db.user.count()).toBe(1);
  expect(await target.db.note.count()).toBe(0);
}, 60000);
