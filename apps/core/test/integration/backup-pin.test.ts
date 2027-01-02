import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';
import { expectJson, httpRequest } from '../fixtures/core';

it('keeps pins outside calendar retention across restarts and requires unpinning before deletion', async () => {
  const pair = await pairedBackup();
  const { source, destination, target, remote, inventory, large, run, removeSnapshot } = pair;
  const first = (await run()).lastPublication!;
  const second = (await run()).lastPublication!;
  const path = '/snapshots/' + second;
  const pin = (pinned: boolean) => destination.send(remote + path, { pinned }, 'PATCH');
  const adminPin = (pinned: boolean) =>
    expectJson(
      200,
      httpRequest(destination.base + '/api/backups' + remote + path, {
        method: 'PATCH',
        token: destination.token,
        body: { pinned },
      })
    );
  const { revision } = await inventory();
  await source.send(target + path, { pinned: true }, 'PATCH', 403);
  await pin(true);
  await pin(true);
  await source.send(target + path, { pinned: false }, 'PATCH', 403);
  await destination.send(remote + path, { pinned: 'false' }, 'PATCH', 400);
  expect(await removeSnapshot(second, 409, { revision })).toMatchObject({ message: 'api.backup.pinned' });
  await destination.restart();
  expect((await pair.browse()).snapshots).toMatchObject([{ id: second, pinned: true }, { id: first }]);
  // The pinned second run must not displace the first from today's daily slot.
  const third = (await run()).lastPublication!;
  expect((await inventory()).snapshots).toMatchObject([{ id: third }, { id: second, pinned: true }, { id: first }]);
  expect((await stat(large(second))).ino).toBe((await stat(large(third))).ino);
  const shorter = { daily: 0, weekly: 0, monthly: 0 };
  await destination.send(remote, shorter, 'PATCH');
  await source.send(target, shorter, 'PATCH');
  await destination.send(remote + '/snapshots/' + third, { pinned: true }, 'PATCH');
  await destination.send(remote + '/snapshots/' + third, { pinned: false }, 'PATCH');
  const latest = (await run()).lastPublication!;
  expect((await inventory()).snapshots).toMatchObject([{ id: latest }, { id: second, pinned: true }]);
  expect(existsSync(large(third))).toBe(false);
  expect((await readFile(large(second))).equals(pair.content)).toBe(true);
  await destination.send(remote, undefined, 'DELETE');
  const retained = await inventory();
  expect(retained.snapshots).toMatchObject([{ id: latest }, { id: second, pinned: true }]);
  const clear = (revision: string, status: number) =>
    destination.send(remote + '/retained', { revision }, 'DELETE', status);
  expect(await clear(retained.revision, 409)).toMatchObject({ message: 'api.backup.pinned' });
  await adminPin(false);
  expect(await clear(retained.revision, 409)).toMatchObject({ message: 'api.backup.changed' });
  await adminPin(true);
  await removeSnapshot(latest);
  expect((await readFile(large(second))).equals(pair.content)).toBe(true);
  expect(await removeSnapshot(second, 409)).toMatchObject({ message: 'api.backup.pinned' });
  await pin(false);
  await removeSnapshot(second);
  expect(existsSync(large(second))).toBe(false);
  await clear((await inventory()).revision, 200);
  expect(existsSync(pair.directory)).toBe(false);
}, 120_000);
