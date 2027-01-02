import { expect, it, vi } from 'vitest';
import { peerCall } from '#build/common/backup-peer';
import { pairedBackup } from '../fixtures/backup-pair';
import { createMember, expectStatus, httpRequest } from '../fixtures/core';

it('rejects a delayed signed commit and revokes peer access even after lifting the freeze', async () => {
  const pair = await pairedBackup();
  const { source, target, destination, remote, state } = pair;
  const { accessToken } = await createMember(destination.base + '/api', destination.owner, 'member');
  const freeze = (token: string, frozen: boolean, status: number) =>
    expectStatus(
      status,
      httpRequest(destination.base + '/api/backups' + remote + '/freeze', {
        method: 'PATCH',
        token,
        body: { frozen },
      })
    );
  await freeze(accessToken, true, 401);
  await destination.send(remote + '/freeze', { frozen: 'false' }, 'PATCH', 400);
  const upload = peerCall(await pair.read());
  expect(await upload('ready', {})).toEqual({ ready: true });
  for (const op of ['freeze', 'recovery.approve', 'snapshot.delete']) await expect(upload(op, {})).rejects.toThrow();
  const delayed = Promise.withResolvers<void>();
  state.holdCommit = delayed.promise;
  await source.send(target + '/trigger', {});
  try {
    await vi.waitFor(() => expect(state.holdCommit).toBeUndefined(), { timeout: 10000 });
    await freeze(destination.token, true, 200);
  } finally {
    delayed.resolve();
  }
  await vi.waitFor(() => expect(state.statusChecks).toBeGreaterThan(0), { timeout: 5000 });
  expect((await pair.inventory()).snapshots).toEqual([]);
  await freeze(accessToken, false, 401);
  await freeze(source.owner, false, 401);
  await expect(upload('snapshot.begin', { sourceCreatedAt: new Date().toISOString() })).rejects.toThrow();
  await freeze(destination.owner, false, 200);
  await expect(upload('ready', {})).rejects.toThrow();
  await source.send(target + '/browse', {}, 'POST', 503);
  await destination.send('/incoming', pair.incomingConfig, 'POST', 409);
}, 60000);
