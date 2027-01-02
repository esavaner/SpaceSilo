import { DAY_MS } from '@repo/shared/common';
import { BackupRunner } from '#build/services/backup-runner.service';
import { readFile, rename, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('backs off through an outage and starts an expired video over after a monthly gap', async () => {
  vi.stubEnv('BACKUP_UPLOAD_KIB_PER_SECOND', '1024');
  const pair = await pairedBackup();
  const { source, target, destination, directory, state, prisma, app, outgoing } = pair;
  const runner = app.get(BackupRunner);
  const first = await pair.run();
  const video = join(pair.folder, 'movie.mp4');
  await rename(join(pair.folder, 'large.bin'), video);
  state.bytes = 0;
  state.dropWrite = true;
  await source.send(target + '/trigger', {});
  const failed = await pair.wait();
  expect(failed).toMatchObject({ retryCount: 1, lastPublication: first.lastPublication });
  expect(state.bytes).toBe(1024 * 1024);
  state.offline = true;
  {
    using now = vi.spyOn(Date, 'now').mockReturnValue(failed.nextRunAt!.getTime());
    await runner.poll();
    const offline = await pair.wait();
    expect(offline).toMatchObject({ retryCount: 2, lastSuccessAt: first.lastSuccessAt });
    expect(offline.nextRunAt!.getTime()).toBe(Date.now() + 120000);
  }
  // Recover a claim left by the next attempt crashing before publication.
  await prisma.backup.update({
    where: { id: outgoing.id },
    data: { running: true, lastRunAt: new Date(), nextRunAt: new Date(0) },
  });
  await runner.poll();
  expect(await pair.read()).toMatchObject({
    running: false,
    lastError: 'api.backup.interrupted',
    retryCount: 3,
    lastPublication: first.lastPublication,
  });
  await destination.stop();
  const old = new Date(Date.now() - 31 * DAY_MS);
  const parts = join(directory, '.parts');
  await utimes(parts, old, old);
  await utimes(join(directory, '.pending'), old, old);
  await destination.restart();
  await expect(stat(parts)).rejects.toMatchObject({ code: 'ENOENT' });
  state.offline = false;
  state.bytes = 0;
  await prisma.backup.update({ where: { id: outgoing.id }, data: { nextRunAt: old } });
  await runner.poll();
  const saved = await pair.wait();
  expect(saved).toMatchObject({ runCount: 2, retryCount: 0, lastError: null });
  expect(state.bytes).toBeGreaterThanOrEqual(pair.content.length);
  const copy = join(directory, saved.lastPublication!, 'files/personal-admin/folder/movie.mp4');
  expect((await readFile(copy)).equals(pair.content)).toBe(true);
}, 60000);
