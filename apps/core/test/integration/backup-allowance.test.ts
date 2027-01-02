import { MAX_BACKUP_RESERVE_MIB } from '@repo/shared/common';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { backupRequests, pairedBackup } from '../fixtures/backup-pair';
import { createMember } from '../fixtures/core';

const MiB = 1024 * 1024;

it('keeps two signed sources within their guarantees through shared data, external pressure and a full rewrite', async () => {
  const pair = await pairedBackup();
  const { destination, source, target, remote, prisma, state } = pair;
  const secondConfig = {
    ...pair.config,
    sourceServerKey: 'cabin',
    sourceServerLabel: 'Cabin',
    sourceServerBaseUrl: 'https://cabin.example.test',
  };
  const outgoing = await source.send('/outgoing', secondConfig);
  const second = '/' + outgoing.id;
  const inbound = { ...secondConfig, pairId: outgoing.pairId, publicKey: outgoing.publicKey };
  const limit = (allowanceMiB: unknown, status = 200) =>
    destination.send(remote + '/allowance', { allowanceMiB }, 'PATCH', status);
  const preview = () => destination.send('/space/preview', { sourceServerKey: 'home' });
  const member = (await createMember(destination.base + '/api', destination.owner, 'member')).accessToken;
  await backupRequests(destination.base + '/api', member)(remote + '/allowance', { allowanceMiB: 8 }, 'PATCH', 401);
  await source.send(target + '/allowance', { allowanceMiB: 100 }, 'PATCH', 403);
  await source.send(target, { allowanceMiB: 100 }, 'PATCH', 400);
  for (const invalid of [-1, 0.5, '1', MAX_BACKUP_RESERVE_MIB + 1]) await limit(invalid, 400);
  await destination.send('/space', { reserveMiB: 1 }, 'PATCH');
  await destination.command({ freeMiB: 19 });
  await limit(6);
  expect(await destination.send('/incoming', { ...inbound, allowanceMiB: 9 }, 'POST', 409)).toMatchObject({
    message: 'api.backup.overcommitted',
  });
  const other = await destination.send('/incoming', { ...inbound, allowanceMiB: 8 });
  await source.send(second, { publicKey: other.publicKey }, 'PATCH');
  expect(await preview()).toMatchObject({
    allowanceMiB: 6,
    usableBytes: 6 * MiB,
    otherCommitmentsBytes: 8 * MiB,
    remainingBytes: 6 * MiB,
  });
  await limit(7, 409);
  await destination.send('/space', { reserveMiB: 2 }, 'PATCH', 409);
  await destination.command({ freeMiB: 32 });
  const runSecond = async () => {
    await source.send(second + '/trigger', {});
    return vi.waitFor(
      async () => {
        const row = await prisma.backup.findUniqueOrThrow({ where: { id: outgoing.id } });
        expect(row.running).toBe(false);
        return row;
      },
      { timeout: 15000 }
    );
  };
  const [first, cabin] = await Promise.all([pair.run(), runSecond()]);
  expect(cabin).toMatchObject({ runCount: 1, lastError: null });
  const stored = await preview();
  expect(stored.committedBytes).toBeGreaterThan(pair.content.length);
  expect(stored).toMatchObject({ temporaryBytes: 0, reservedBytes: 0, uncertain: false });
  await destination.send(remote + '/snapshots/' + first.lastPublication, { pinned: true }, 'PATCH');
  await pair.run();
  const reused = await preview();
  expect(reused.committedBytes).toBeGreaterThan(stored.committedBytes);
  expect(reused.committedBytes).toBeLessThan(6 * MiB);
  expect(await destination.send(remote + '/recount', {})).toMatchObject({
    committedBytes: reused.committedBytes,
    temporaryBytes: 0,
  });
  await writeFile(join(pair.folder, 'large.bin'), Buffer.alloc(pair.content.length, 99));
  state.bytes = 0;
  await source.send(target + '/trigger', {});
  const refused = await pair.wait();
  expect(refused.lastError).toBe('api.backup.allowance');
  expect(refused.shortfallBytes).toBeGreaterThan(4 * MiB);
  expect(state.bytes).toBe(0);
  expect((await readFile(pair.large(first.lastPublication!))).equals(pair.content)).toBe(true);
  await destination.send('/' + other.id + '/allowance', { allowanceMiB: 12 }, 'PATCH');
  await destination.command({ freeMiB: 5 });
  expect(await runSecond()).toMatchObject({ lastError: 'api.backup.lowSpace', runCount: 1 });
  await destination.command({ freeMiB: 13 });
  // Even a source without a cap must leave the other source's unused
  // guarantee alone. There is room for only one full rewrite.
  await limit(null);
  await source.send(target + '/trigger', {});
  expect((await pair.wait()).lastError).toBe('api.backup.lowSpace');
  expect(state.bytes).toBe(0);
  await limit(6);
  expect(await runSecond()).toMatchObject({ lastError: null, runCount: 2 });
  expect((await pair.inventory()).snapshots).toHaveLength(2);
}, 120_000);
