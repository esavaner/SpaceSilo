import { transferChunkSize } from '@repo/shared/common';
import { expect, it } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('settles an interrupted chunk after restart, counts stopped staging and fails closed on uncertain totals', async () => {
  const pair = await pairedBackup();
  const { destination, source, target, remote, state } = pair;
  const read = async () => (await destination.send('', undefined, 'GET'))[0].space;
  await destination.send(remote + '/allowance', { allowanceMiB: 6 }, 'PATCH');
  await destination.command('interruptCharge');
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBeTruthy();
  expect((await read()).reservedBytes).toBeGreaterThanOrEqual(transferChunkSize);
  await destination.restart();
  const staged = await read();
  expect(staged.reservedBytes).toBe(0);
  expect(staged.temporaryBytes).toBeGreaterThan(transferChunkSize);
  expect(await destination.send(remote + '/recount', {})).toMatchObject({
    committedBytes: 0,
    temporaryBytes: staged.temporaryBytes,
  });
  // Retain the already admitted prefix when the admin lowers the limit between chunks.
  state.afterWrite = async () => {
    await destination.send(remote + '/allowance', { allowanceMiB: 4 }, 'PATCH');
  };
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.allowance');
  expect((await read()).temporaryBytes).toBeGreaterThan(staged.temporaryBytes);
  await destination.send(remote + '/allowance', { allowanceMiB: 6 }, 'PATCH');
  state.bytes = 0;
  await pair.run();
  expect(state.bytes).toBeLessThan(pair.content.length);
  expect(await read()).toMatchObject({ temporaryBytes: 0, reservedBytes: 0, uncertain: false });
  await destination.send(remote + '/allowance', { allowanceMiB: 0 }, 'PATCH');
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.allowance');
  await destination.send(remote + '/allowance', { allowanceMiB: null }, 'PATCH');
  expect((await read()).allowanceMiB).toBeNull();
  await destination.command('interruptPurge');
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.accounting');
  expect((await read()).uncertain).toBe(true);
  await destination.send(remote + '/recount', {});
  expect((await read()).uncertain).toBe(false);
  await pair.run();
}, 120_000);
