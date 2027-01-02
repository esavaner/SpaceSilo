import { BackupRunner } from '#build/services/backup-runner.service';
import { expect, it, vi } from 'vitest';
import { startPair } from '../fixtures/backup-pair';

it('requires trusted, matching approval on both servers before pairing or changing a schedule, and allows a local stop during a paused manual run', async () => {
  const pair = await startPair();
  const { source, destination, target, state, remote } = pair;
  expect(await destination.send('/incoming', pair.incomingConfig)).toMatchObject({ id: pair.incoming.id });
  // Unknown CA, mismatched approval and offline peer all leave the source pending.
  await source.send(target, pair.confirm, 'PATCH', 503);
  destination.trust();
  await destination.send(remote, { copyFiles: false, entireLibrary: true }, 'PATCH', 400);
  await source.send(target, { ...pair.confirm, entireLibrary: true }, 'PATCH', 503);
  expect((await pair.read()).entireLibrary).toBe(false);
  await source.send(target, { ...pair.confirm, copyNotes: false }, 'PATCH', 503);
  state.offline = true;
  await source.send(target, pair.confirm, 'PATCH', 503);
  await source.send(target + '/trigger', {}, 'POST', 409);
  state.offline = false;
  state.tamper = true;
  await source.send(target, pair.confirm, 'PATCH', 503);
  expect((await pair.read()).pending).toBe(true);
  state.tamper = false;
  expect(await source.send(target, pair.confirm, 'PATCH')).toMatchObject({
    pending: false,
    nextRunAt: expect.any(String),
  });
  expect(await source.send(target, pair.confirm, 'PATCH')).toMatchObject({ pending: false });
  const change = { active: false, daily: 1, weekly: 0, monthly: 0 };
  await destination.send(remote, change, 'PATCH');
  state.offline = true;
  await source.send(target, change, 'PATCH', 503);
  expect((await pair.read()).active).toBe(true);
  state.offline = false;
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.peer');
  expect(await source.send(target, change, 'PATCH')).toMatchObject({ active: false, nextRunAt: null });

  const { prisma, outgoing } = pair;
  await destination.send(remote + '/stop', {}, 'POST', 403);
  await source.send(target + '/freeze', { frozen: true }, 'PATCH', 403);
  state.stallWrite = true;
  await source.send(target + '/trigger', {});
  await vi.waitFor(() => expect(state.stallWrite).toBe(false), { timeout: 5000 });
  await source.send(target + '/stop', {});
  await vi.waitFor(() => expect(state.stalledClosed).toBe(true));
  await source.send(target + '/trigger', {}, 'POST', 404);
  await pair.app.get(BackupRunner).poll();
  expect(await prisma.backup.findUnique({ where: { id: outgoing.id } })).toBeNull();
  expect(state.statusChecks).toBe(0);
  expect((await pair.inventory()).snapshots).toEqual([]);
}, 120_000);
