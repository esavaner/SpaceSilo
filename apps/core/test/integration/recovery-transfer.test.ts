import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { setupRecovery } from '../fixtures/recovery';
import { readFile, readdir, stat } from 'node:fs/promises';
import { backupCategories, recoveryBytes, transferChunkSize } from '@repo/shared/common';
import { sha256 } from '../fixtures/core';
it('resumes a held date after a mid-file interruption, expiry and both restarts, then safely cancels', async () => {
  const { target, destination, approve, point, id, state, run, removeSnapshot, inventory, large, content, remote } =
    await setupRecovery();
  const key = await approve();
  // Two metadata files and the first 2 MiB of the first original are durable.
  state.dropRecoveryAt = 4;
  await target.post(id + '/start', key);
  const paused = await target.wait('api.backup.peer');
  expect(paused.bytes).toBe(point.manifest.size + point.recovery.size + transferChunkSize);
  expect(paused.verified).toBe(2);
  await target.post(id + '/start', key, 409);
  await target.write();
  await target.command('lowSpace');
  await target.post(id + '/retry');
  expect((await target.wait('api.backup.lowSpace')).bytes).toBe(paused.bytes);
  expect(state.recoveryReads).toBe(4);
  await target.command('freeSpace');
  await destination.command('expireRecovery');
  await destination.restart();
  await target.restart();
  await target.write();
  await target.post(id + '/retry');
  await target.wait('api.backup.approvalExpired');
  const snapshot = remote + '/snapshots/' + point.snapshot;
  await destination.send(snapshot, { pinned: true }, 'PATCH');
  await destination.send(snapshot, { pinned: false }, 'PATCH');
  await run();
  expect(await removeSnapshot(point.snapshot, 409)).toMatchObject({ message: 'api.backup.recovering' });
  await destination.send(remote, undefined, 'DELETE');
  const clear = async (status: number) =>
    destination.send(
      remote + '/retained',
      { revision: (await inventory()).revision, confirmLastComplete: true },
      'DELETE',
      status
    );
  await clear(409);
  expect(await approve()).toEqual(key);
  // Stop the replacement while a chunk is in flight. Startup must resume
  // automatically, without another owner request or the old pair.
  state.stallRecoveryAt = 6;
  await target.post(id + '/retry');
  await vi.waitFor(() => expect(state.recoveryReads).toBe(6), { timeout: 5000 });
  await target.restart();
  const staged = await target.wait('staged');
  expect(staged.bytes).toBe(recoveryBytes(point, backupCategories));
  expect(state.recoveryReads).toBe(5 + point.stats.totalCount + 2);
  const folder = join(target.files, '_recovery-' + id);
  const file = join(folder, sha256('files/personal-admin/folder/large.bin'));
  expect(sha256(await readFile(file))).toBe(sha256(content));
  expect((await stat(file)).nlink).toBe(1);
  await target.restart();
  expect((await target.status()).job).toEqual(staged);
  await target.write();
  await clear(409);
  state.offline = true;
  await target.post(id + '/cancel');
  await target.wait('api.backup.peer');
  state.offline = false;
  await clear(409);
  await target.post(id + '/retry');
  await target.wait(null);
  expect(await readdir(target.files)).not.toContain('_recovery-' + id);
  expect(sha256(await readFile(large(point.snapshot)))).toBe(sha256(content));
  await clear(200);
}, 60000);
