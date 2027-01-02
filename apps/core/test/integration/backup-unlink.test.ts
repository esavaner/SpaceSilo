import type { BackupResponse } from '@repo/shared/server';
import { existsSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pairedBackup } from '../fixtures/backup-pair';

it('keeps snapshots after unlink and clears only the old pair after pairing again', async () => {
  const pair = await pairedBackup();
  const { source, destination, target, remote, directory, content } = pair;
  await destination.send(remote + '/allowance', { allowanceMiB: 6 }, 'PATCH');
  await pair.run();
  await pair.run();
  const [{ id: latest }, { id: older }] = (await pair.inventory()).snapshots;

  await destination.send(remote, undefined, 'DELETE');
  await source.send(target + '/browse', {}, 'POST', 503);
  expect((await pair.inventory()).snapshots).toHaveLength(2);
  for (let i = 0; i < 2; i++) {
    await destination.send(remote, undefined, 'DELETE');
    await source.send(target, undefined, 'DELETE');
  }
  expect((await pair.inventory()).snapshots).toHaveLength(2);
  const again = await source.send('/outgoing', pair.config);
  const replacement = await destination.send('/incoming', {
    ...pair.config,
    pairId: again.pairId,
    publicKey: again.publicKey,
  });
  expect(replacement.id).not.toBe(pair.incoming.id);
  const capacity = () => destination.send('/space/preview', { sourceServerKey: 'home' });
  expect((await capacity()).committedBytes).toBeGreaterThan(content.length);
  expect((await capacity()).allowanceMiB).toBe(6);
  expect(existsSync(pair.large(older))).toBe(true);
  const bytes = (await destination.usage()).bytes;
  await rename(join(directory, latest), join(directory, '.removing'));
  expect((await destination.usage()).bytes).toBeLessThan(bytes);
  await rename(join(directory, '.removing'), join(directory, latest));
  await pair.removeSnapshot(older);
  expect((await pair.inventory()).snapshots).toMatchObject([{ id: latest }]);
  expect((await readFile(pair.large(latest))).equals(content)).toBe(true);
  await destination.usage();
  await destination.send(remote + '/retained', { revision: (await pair.inventory()).revision }, 'DELETE');
  expect(await destination.cached()).toMatchObject({ status: 'stale' });
  expect(existsSync(directory)).toBe(false);
  expect((await capacity()).committedBytes).toBe(0);
  expect((await destination.send('', undefined, 'GET')).map((row: BackupResponse) => row.id)).toEqual([replacement.id]);
  expect(await readFile(pair.photo, 'utf8')).toBe('original photo');
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
}, 120_000);
