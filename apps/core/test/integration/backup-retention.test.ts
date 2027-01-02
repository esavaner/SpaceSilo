import { existsSync } from 'node:fs';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BackupRunner } from '#build/services/backup-runner.service';
import { expect, it, vi } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('recovers scheduled runs and protects retained copies during backup, restore and deletion', async () => {
  const pair = await pairedBackup();
  const { prisma, state, source, target, remote, destination, directory, folder, note, content } = pair;
  const change = { active: false, daily: 1, weekly: 0, monthly: 0 };
  await destination.send(remote, change, 'PATCH');
  await source.send(target, change, 'PATCH');
  await unlink(join(folder, 'small.txt'));
  await prisma.note.delete({ where: { id: note.id } });
  await pair.run();
  await pair.run();
  const [second, { id: first }] = (await pair.browse()).snapshots;
  if (!first || !second.id) throw new Error('Missing retained snapshots');
  const secondMetadata = await pair.metadataBytes(second.id);
  // A fresh file with the same contents must not be counted as a hard link.
  await unlink(join(folder, 'large.bin'));
  await writeFile(join(folder, 'large.bin'), content);
  const runner = pair.app.get(BackupRunner);
  await prisma.backup.update({ where: { id: pair.outgoing.id }, data: { running: true, lastRunAt: new Date(0) } });
  using find = vi.spyOn(prisma.backup, 'findMany').mockRejectedValueOnce(new Error('Offline'));
  await runner.poll();
  expect((await pair.read()).running).toBe(true);
  find.mockRestore();
  await runner.poll();
  expect(await pair.read()).toMatchObject({ running: false, lastError: 'api.backup.interrupted' });

  state.stallWrite = true;
  await source.send(target + '/trigger', {});
  await vi.waitFor(() => expect(state.stallWrite).toBe(false), { timeout: 5000 });
  await pair.removeSnapshot(first, 409);
  await source.send(target + '/trigger', {}, 'POST', 409);
  {
    using clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 25 * 60 * 60_000);
    await runner.poll();
  }
  expect(await pair.wait()).toMatchObject({
    lastError: 'api.backup.timeout',
    runCount: 2,
    retryCount: 0,
    nextRunAt: null,
  });
  expect((await pair.browse()).snapshots).toHaveLength(2);
  await destination.send(remote, { active: true }, 'PATCH');
  await source.send(target, { active: true }, 'PATCH');
  await prisma.backup.update({ where: { id: pair.outgoing.id }, data: { nextRunAt: new Date(0) } });
  await Promise.all([runner.poll(), runner.poll()]);
  expect(await pair.wait()).toMatchObject({ runCount: 3, lastError: null });
  expect((await pair.read()).nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  const retained = (await pair.browse()).snapshots;
  expect(retained).toHaveLength(2);
  expect(existsSync(pair.large(first))).toBe(false);
  expect(existsSync(pair.large(second.id))).toBe(true);
  const third = retained[0].id!;
  const sharedBytes = content.length + 'original photo'.length + 'sidecar'.length;
  const retainedBytes = sharedBytes + secondMetadata + content.length + (await pair.metadataBytes(third));
  expect(await destination.usage()).toMatchObject({ bytes: retainedBytes, count: 10 });

  const release = Promise.withResolvers<void>();
  state.holdRestore = release.promise;
  const restoring = pair.restore(third, 'files/personal-admin/folder');
  try {
    await vi.waitFor(() => expect(state.holdRestore).toBeUndefined(), { timeout: 5000 });
    await pair.removeSnapshot(third, 409);
  } finally {
    release.resolve();
  }
  await restoring;
  const { revision } = await pair.inventory();
  await source.send(target + '/snapshots/' + third, { revision }, 'DELETE', 403);
  await destination.send(remote + '/retained', { revision }, 'DELETE', 409);
  expect(await destination.cached()).toMatchObject({ status: 'ready' });
  await pair.removeSnapshot(third);
  expect(await destination.cached()).toMatchObject({ status: 'stale' });
  expect((await pair.inventory()).snapshots).toEqual([second]);
  expect((await destination.send('', undefined, 'GET'))[0]).toMatchObject({ stats: { totalCount: 3 } });
  await pair.removeSnapshot(second.id, 409, { revision });
  await pair.removeSnapshot(third, 200, { revision });
  expect((await readFile(pair.large(second.id))).equals(content)).toBe(true);
  expect((await pair.run()).runCount).toBe(4);
  const fourth = (await pair.inventory()).snapshots[0].id;
  const photoIn = (id: string) => join(directory, id, 'photos', 'personal-admin', 'example.jpg');
  expect((await stat(photoIn(fourth))).ino).toBe((await stat(photoIn(second.id))).ino);
  await pair.removeSnapshot(second.id);
  expect(await readFile(photoIn(fourth), 'utf8')).toBe('original photo');
  await pair.removeSnapshot(fourth);
  expect((await destination.send('', undefined, 'GET'))[0]).toMatchObject({ stats: null, lastSuccessAt: null });
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
  state.bytes = 0;
  expect((await pair.run()).runCount).toBe(5);
  expect(state.bytes).toBeGreaterThan(content.length);
}, 120_000);
