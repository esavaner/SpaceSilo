import { MAX_BACKUP_RESERVE_MIB } from '@repo/shared/common';
import { readFile, stat } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { recoveryPair } from '../fixtures/backup-pair';
import { expectJson, httpRequest } from '../fixtures/core';

it('protects receiver history across scope changes, cleanup retries and loss of the source', async () => {
  const pair = await recoveryPair();
  const { remote, destination, source, target, inventory, run, removeSnapshot, large } = pair;
  const hold = (holdDays: number, status = 200, revision?: string) =>
    destination.send(remote + '/hold', { holdDays, revision }, 'PATCH', status);
  const preview = (holdDays: number) => destination.send(remote + '/hold/preview', { holdDays });
  const admin = (body: object) =>
    expectJson(
      200,
      httpRequest(destination.base + '/api/backups' + remote + '/hold', {
        method: 'PATCH',
        token: destination.token,
        body,
      })
    );
  await source.send(target + '/hold', { holdDays: 0 }, 'PATCH', 403);
  await source.send(target + '/hold/preview', { holdDays: 0 }, 'POST', 403);
  await destination.send(remote, { holdDays: 1 }, 'PATCH', 400);
  for (const holdDays of [-1, 366, 1.5, '0', null])
    await destination.send(remote + '/hold', { holdDays }, 'PATCH', 400);
  await hold(7);
  const first = (await run()).lastPublication!;
  const second = (await run()).lastPublication!;
  const stale = await preview(0);
  const third = (await run()).lastPublication!;
  await hold(0, 409);
  await hold(0, 409, stale.revision);
  const change = await preview(1);
  expect(change.currentDays).toBe(7);
  expect(change.affected).toHaveLength(3);
  for (const date of change.affected)
    expect(Date.parse(date.holdUntil) - Date.parse(date.publishedAt)).toBe(86_400_000);
  await hold(0, 409, change.revision);
  await admin({ holdDays: 1, revision: change.revision });
  await pair.approve({ copyNotes: false });
  const partial = (await run()).lastPublication!;
  expect((await inventory()).snapshots).toMatchObject([
    { id: partial, coverage: 'partial' },
    { id: third },
    { id: second },
    { id: first, holdUntil: change.affected[2].holdUntil },
  ]);
  expect((await stat(large(first))).ino).toBe((await stat(large(third))).ino);
  await hold(0, 200, (await preview(0)).revision);
  // Neither shortening the policy nor failing for low space authorizes pruning.
  await destination.send('/space', { reserveMiB: MAX_BACKUP_RESERVE_MIB }, 'PATCH');
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.lowSpace');
  expect((await inventory()).snapshots).toHaveLength(4);
  await destination.send('/space', { reserveMiB: 0 }, 'PATCH');
  await destination.command('blockPruning');
  const latest = await run();
  expect(latest.cleanupPending).toBe(true);
  await admin({ holdDays: 2 });
  await pair.destroy();
  await destination.restart();
  expect((await destination.send('', undefined, 'GET'))[0]).toMatchObject({ holdDays: 2, cleanupPending: false });
  expect((await inventory()).snapshots).toMatchObject([
    { id: latest.lastPublication },
    { id: partial },
    { id: third, coverage: 'complete' },
    { id: first },
  ]);
  expect((await readFile(large(first))).equals(pair.content)).toBe(true);
  expect(await removeSnapshot(first, 409)).toMatchObject({ message: 'api.backup.held' });
  await destination.send(remote, undefined, 'DELETE');
  await destination.restart();
  const clear = async (status: number, confirmLastComplete = false) =>
    destination.send(
      remote + '/retained',
      { revision: (await inventory()).revision, confirmLastComplete },
      'DELETE',
      status
    );
  expect(await clear(409, true)).toMatchObject({ message: 'api.backup.held' });
  expect(await removeSnapshot(first, 409)).toMatchObject({ message: 'api.backup.held' });
  await hold(0, 200, (await preview(0)).revision);
  expect(await clear(409)).toMatchObject({ message: 'api.backup.lastComplete' });
  await clear(200, true);
}, 120_000);
