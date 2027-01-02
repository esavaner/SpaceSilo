import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { recoveryPair } from '../fixtures/backup-pair';

it('refuses database edits and late filesystem changes without publishing mixed dates', async () => {
  const pair = await recoveryPair();
  const { source, target, prisma, state } = pair;
  const first = await pair.run();
  const file = join(pair.folder, 'small.txt');
  for (const change of [
    async () => {
      await prisma.shelf.update({ where: { id: 'personal-admin' }, data: { name: 'Changed' } });
    },
    async () => {
      await writeFile(file, 'changed!');
    },
    async () => {
      await mkdir(join(pair.tempDir, 'storage', 'new-shelf'));
    },
  ]) {
    state.afterWrite = change;
    await source.send(target + '/trigger', {});
    expect(await pair.wait()).toMatchObject({
      runCount: 1,
      lastError: 'api.backup.captureChanged',
      lastPublication: first.lastPublication,
    });
    expect((await pair.browse()).snapshots).toHaveLength(1);
  }
  state.afterWrite = () => mkdir(join(pair.tempDir, 'storage', '_backups'));
  expect((await pair.run()).runCount).toBe(2);
}, 120_000);
