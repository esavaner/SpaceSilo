import { MAX_BACKUP_RESERVE_MIB, transferChunkSize } from '@repo/shared/common';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('stops before transfer and between chunks, preserves the last good copy and resumes after recovery', async () => {
  const pair = await pairedBackup();
  const { source, destination, target, state, folder, content } = pair;
  const reserve = (reserveMiB: number) => destination.send('/space', { reserveMiB }, 'PATCH');
  const fail = async (reason: string) => {
    await source.send(target + '/trigger', {});
    expect(await pair.wait()).toMatchObject({ running: false, lastError: reason });
  };
  expect(await reserve(MAX_BACKUP_RESERVE_MIB)).toMatchObject({ status: 'low' });
  await destination.restart();
  await fail('api.backup.lowSpace');
  expect(state.bytes).toBe(0);
  expect((await destination.send('', undefined, 'GET'))[0].space).toMatchObject({
    reserveMiB: MAX_BACKUP_RESERVE_MIB,
    availableBytes: expect.any(Number),
    status: 'low',
  });
  await reserve(0);
  await rename(destination.storage, destination.storage + '-offline');
  await fail('api.backup.spaceUnavailable');
  await rename(destination.storage + '-offline', destination.storage);
  const first = await pair.run();
  const changed = Buffer.alloc(content.length, 42);
  await writeFile(join(folder, 'large.bin'), changed);
  state.afterWrite = () => reserve(MAX_BACKUP_RESERVE_MIB);
  await fail('api.backup.lowSpace');
  expect(await pair.read()).toMatchObject({ lastSuccessAt: first.lastSuccessAt, runCount: 1 });
  expect((await pair.browse()).snapshots).toMatchObject([{ id: first.lastPublication }]);
  expect((await readFile(pair.large(first.lastPublication!))).equals(content)).toBe(true);
  await reserve(0);
  state.bytes = 0;
  const retry = await pair.run();
  expect(retry.runCount).toBe(2);
  expect(state.bytes).toBeLessThan(content.length);
  expect(state.bytes).toBeGreaterThanOrEqual(content.length - transferChunkSize);
  expect((await readFile(pair.large(retry.lastPublication!))).equals(changed)).toBe(true);
}, 120_000);
