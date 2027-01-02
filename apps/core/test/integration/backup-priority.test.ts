import { BackupRunner } from '#build/services/backup-runner.service';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('yields the same pair to a restore between writes and resumes without publishing twice', async () => {
  const pair = await pairedBackup();
  const { source, target, state, app } = pair;
  const first = await pair.run();
  await writeFile(join(pair.folder, 'large.bin'), Buffer.alloc(pair.content.length, 2));
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  state.afterWrite = () => writing.promise;
  state.holdRestore = release.promise;
  const runner = app.get(BackupRunner);
  using interactive = vi.spyOn(runner, 'interactive');
  await source.send(target + '/trigger', {});
  await vi.waitFor(() => expect(state.afterWrite).toBeUndefined(), { timeout: 5000 });
  const restoring = pair.restore(first.lastPublication!, 'files/personal-admin/folder/small.txt');
  try {
    await vi.waitFor(() => expect(interactive).toHaveBeenCalled());
    writing.resolve();
    await vi.waitFor(() => expect(state.holdRestore).toBeUndefined(), { timeout: 5000 });
    expect(await source.send('', undefined, 'GET')).toMatchObject([{ running: true, waiting: true }]);
    expect((await pair.inventory()).snapshots).toHaveLength(1);
  } finally {
    writing.resolve();
    release.resolve();
  }
  expect(await restoring).toEqual({ restored: 0, skipped: 1 });
  expect(await pair.wait()).toMatchObject({ runCount: 2, lastError: null });
  expect((await pair.inventory()).snapshots).toHaveLength(2);
}, 60000);
