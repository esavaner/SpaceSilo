import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BackupRunner } from '#build/services/backup-runner.service';
import { expect, it, vi } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('reconciles a dropped receipt, retries pruning independently and runs the next schedule', async () => {
  const pair = await pairedBackup();
  const { destination, source, target, remote, prisma, state, directory } = pair;
  const runner = pair.app.get(BackupRunner);
  const change = { daily: 0, weekly: 0, monthly: 0 };
  await destination.send(remote, change, 'PATCH');
  await source.send(target, change, 'PATCH');
  await pair.run();
  await destination.command('blockPruning');
  state.dropCommit = true;
  state.dropStatus = true;
  await source.send(target + '/trigger', {});
  await vi.waitFor(() => expect(state.statusChecks).toBe(1), { timeout: 5000 });
  const pending = await pair.read();
  expect(pending).toMatchObject({ running: true, runCount: 1, pendingPublication: expect.any(String) });
  await source.send(target + '/trigger', {}, 'POST', 409);
  state.dropStatus = false;
  // Recover the durable claim as on startup. Only query the signed status, never resend data.
  const bytes = state.bytes;
  const result = await vi.waitFor(
    async () => {
      await runner.poll();
      const row = await pair.read();
      expect(row.running).toBe(false);
      return row;
    },
    { timeout: 5000 }
  );
  expect(result).toMatchObject({ runCount: 2, cleanupPending: true, pendingPublication: null });
  expect(result.lastPublication?.endsWith(pending.pendingPublication!)).toBe(true);
  expect(state.statusChecks).toBeGreaterThanOrEqual(2);
  expect(state.bytes).toBe(bytes);
  const incoming = async () => (await destination.send('', undefined, 'GET'))[0];
  expect(await incoming()).toMatchObject({
    runCount: 2,
    lastError: null,
    cleanupPending: true,
    stats: result.lastStats,
    lastSuccessAt: result.lastSuccessAt!.toISOString(),
  });
  const { snapshots } = await pair.browse();
  expect(snapshots).toMatchObject([{ id: result.lastPublication }]);
  expect((await readFile(pair.large(snapshots[0].id!))).equals(pair.content)).toBe(true);
  expect(existsSync(join(directory, '.removing'))).toBe(true);
  await vi.waitFor(async () => {
    const activity = await prisma.notification.findFirstOrThrow({
      where: { userId: source.adminId, key: 'backup:' + result.id + ':' + result.lastRunAt!.getTime() },
    });
    expect(activity.event).toMatchObject({ kind: 'backup', cleanupPending: true });
  });

  await destination.command('retry');
  expect(existsSync(join(directory, '.removing'))).toBe(false);
  expect(await incoming()).toMatchObject({ runCount: 2, cleanupPending: false });
  await vi.waitFor(async () => {
    await runner.poll();
    expect((await pair.read()).cleanupPending).toBe(false);
  });
  expect((await pair.read()).runCount).toBe(2);
  await prisma.backup.update({ where: { id: result.id }, data: { nextRunAt: new Date(0) } });
  await runner.poll();
  const third = await pair.wait();
  expect(third).toMatchObject({ runCount: 3, lastError: null, cleanupPending: false });
  expect((await pair.browse()).snapshots).toHaveLength(1);

  // Simulate a source restart with the third commit still unacknowledged and the peer offline.
  state.offline = true;
  await prisma.backup.update({
    where: { id: result.id },
    data: {
      running: true,
      lastRunAt: new Date(0),
      progressAt: new Date(0),
      runCount: 2,
      lastPublication: result.lastPublication,
      pendingPublication: third.lastPublication!.slice(-36),
    },
  });
  await vi.waitFor(async () => {
    await runner.poll();
    expect(await pair.read()).toMatchObject({
      running: false,
      runCount: 2,
      lastError: 'api.backup.timeout',
      pendingPublication: expect.any(String),
    });
  });
  await source.send(target + '/trigger', {}, 'POST', 503);
  state.offline = false;
  await vi.waitFor(async () => {
    await runner.poll();
    expect(await pair.read()).toMatchObject({
      runCount: 3,
      lastError: null,
      pendingPublication: null,
      lastPublication: third.lastPublication,
    });
  });
  expect((await incoming()).runCount).toBe(3);
  expect((await pair.browse()).snapshots).toHaveLength(1);
}, 120_000);
