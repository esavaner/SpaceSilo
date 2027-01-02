import type { BackupResponse, RecoveryPoint } from '@repo/shared/common';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { backupRequests, recoveryPair, startReceiver } from '../fixtures/backup-pair';
import { createMember, credentials, expectJson, expectStatus, httpRequest, sha256 } from '../fixtures/core';
import { replacement } from '../fixtures/recovery';

type Server = { send: ReturnType<typeof backupRequests> };

async function connect(from: Server, to: Server, settings: object) {
  const outgoing: BackupResponse = await from.send('/outgoing', settings);
  const incoming: BackupResponse = await to.send('/incoming', {
    ...settings,
    pairId: outgoing.pairId,
    publicKey: outgoing.publicKey,
  });
  const path = '/' + outgoing.id;
  await from.send(path, { publicKey: incoming.publicKey }, 'PATCH');
  const run = async () => {
    await from.send(path + '/trigger', {});
    await vi.waitFor(
      async () => {
        const plans: BackupResponse[] = await from.send('', undefined, 'GET');
        expect(plans.find((plan) => plan.id === outgoing.id)).toMatchObject({ running: false, lastError: null });
      },
      { timeout: 10000 }
    );
    return (await to.send('/' + incoming.id + '/browse', {})).snapshots;
  };
  return { path, incoming, run };
}

it('isolates an offline peer, recovers a pre-rewrite date while frozen and pairs both directions afresh', async () => {
  const pair = await recoveryPair();
  const { destination: a, source: b, remote, incoming, config } = pair;
  await using cleanup = new AsyncDisposableStack();
  const c = await startReceiver(cleanup);
  const cert = await readFile(join(a.tempDir, 'cert.pem'), 'utf8');
  const trust = join(a.tempDir, 'trust.pem');
  await writeFile(trust, cert + '\n' + (await readFile(join(c.tempDir, 'cert.pem'), 'utf8')));
  await a.restart(undefined, trust);

  // Keep the address when replacing B. Count attempts even while B is offline.
  let upstream = b.base;
  const offlineRequests: string[] = [];
  let dropReceipt = false;
  const proxy = createServer({ cert, key: await readFile(join(a.tempDir, 'key.pem')) }, (req, res) => {
    if (!upstream) {
      offlineRequests.push(String(req.headers['x-backup-op']));
      return res.destroy();
    }
    const relay = request(upstream + req.url, { method: req.method, headers: req.headers }, (response) => {
      if (dropReceipt && req.headers['x-backup-op'] === 'snapshot.commit') {
        response.resume();
        upstream = '';
        return res.destroy();
      }
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
    });
    relay.on('error', () => res.destroy());
    req.pipe(relay);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  cleanup.defer(() => {
    proxy.close();
    proxy.closeAllConnections();
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const reverse = {
    ...config,
    sourceServerLabel: 'Archive',
    sourceServerKey: 'archive',
    sourceServerBaseUrl: a.url,
    destinationServerLabel: 'Home',
    destinationServerKey: 'home',
    destinationServerBaseUrl: 'https://127.0.0.1:' + address.port,
  };
  const other = await connect(a, c, { ...reverse, destinationServerKey: 'third', destinationServerBaseUrl: c.url });
  const reversePlan = await connect(a, b, reverse);
  await writeFile(join(a.tempDir, 'receiver-files', 'personal-admin', 'local.txt'), 'A only');
  await createMember(pair.apiUrl, b.owner, 'member');
  const [reverseDates, forward] = await Promise.all([reversePlan.run(), pair.run()]);
  expect(reverseDates).toHaveLength(1);
  expect(forward.runCount).toBe(1);
  const good = forward.lastPublication!;
  await a.command('deferPruning');
  await writeFile(join(pair.folder, 'large.bin'), Buffer.alloc(pair.content.length, 42));
  await writeFile(join(pair.folder, 'small.txt'), 'rewritten');
  await writeFile(pair.photo, 'changed photo');
  await pair.prisma.note.update({ where: { id: pair.note.id }, data: { content: 'changed note' } });
  const changed = await pair.run();
  expect(changed.cleanupPending).toBe(true);
  expect(sha256(await readFile(pair.large(changed.lastPublication!)))).not.toBe(sha256(pair.content));
  dropReceipt = true;
  await a.send(reversePlan.path + '/trigger', {});
  await vi.waitFor(() => expect(offlineRequests).toContain('snapshot.status'), { timeout: 10000 });
  const offline = offlineRequests.length;
  await backupRequests(a.base + '/api', a.token)(reversePlan.path + '/stop', {});
  await a.send(remote + '/freeze', { frozen: true }, 'PATCH');
  await a.send(remote, undefined, 'DELETE');
  await a.restart();
  await a.command('retry');
  expect(offlineRequests).toHaveLength(offline);
  expect(await other.run()).toHaveLength(1);
  await a.send(reversePlan.path + '/trigger', {}, 'POST', 404);
  const frozen = async () => {
    const plans: BackupResponse[] = await a.send('', undefined, 'GET');
    expect(plans.find((plan) => plan.id === incoming.id)).toMatchObject({
      unlinked: true,
      frozen: true,
      cleanupPending: true,
    });
    expect((await pair.inventory()).snapshots).toMatchObject([{ id: changed.lastPublication }, { id: good }]);
  };
  await frozen();
  const pin = remote + '/snapshots/' + good;
  await a.send(pin, { pinned: true }, 'PATCH');
  await a.send(pin, { pinned: false }, 'PATCH', 409);
  await a.send(remote + '/hold', { holdDays: 2 }, 'PATCH');
  await a.send(remote + '/hold/preview', { holdDays: 0 }, 'POST', 409);
  await a.send(remote + '/hold', { holdDays: 0 }, 'PATCH', 409);
  expect(await pair.removeSnapshot(good, 409)).toMatchObject({ message: 'api.backup.frozen' });
  await expectStatus(
    401,
    httpRequest(a.base + '/api/backups' + pin, {
      method: 'DELETE',
      token: b.owner,
      body: { revision: (await pair.inventory()).revision },
    })
  );
  await a.send(
    remote + '/retained',
    { revision: (await pair.inventory()).revision, confirmLastComplete: true },
    'DELETE',
    409
  );
  await pair.destroy();
  expect(existsSync(pair.tempDir)).toBe(false);

  const target = await replacement(a.tempDir);
  const api = a.base + '/api/recovery/';
  const dates: RecoveryPoint[] = await expectJson(200, httpRequest(api + 'dates/' + incoming.id, { token: a.owner }));
  const { backupId, snapshot, revision } = dates.find((date) => date.snapshot === good)!;
  const selection = { backupId, snapshot, revision };
  const { job } = await target.post('prepare', { ...selection, serverUrl: a.url });
  const approve = (token: string) =>
    httpRequest(api + 'approve', {
      token,
      method: 'POST',
      body: { ...selection, id: job.id, publicKey: job.publicKey, replacement: job.replacement },
    });
  await expectStatus(401, approve(b.owner));
  await target.post(job.id + '/start', await expectJson(201, approve(a.token)));
  await target.wait('staged');
  await target.post(job.id + '/import');
  await target.wait('complete');
  await target.restart();
  await frozen();
  const file = '/files/download?shelfId=personal-admin&fileUri=folder/large.bin';
  await expectStatus(401, target.get(file, b.token));
  await expectStatus(401, target.login(credentials('admin')));
  const user = await target.db.user.findUniqueOrThrow({ where: { email: 'admin@example.test' } });
  expect(user.role).toBe('user');
  const password = 'Recovered-test-456';
  const member = await target.db.user.findUniqueOrThrow({ where: { email: 'member@example.test' } });
  await target.resetPassword(member.id, password);
  const denied = await expectJson(200, target.login({ email: member.email, password }));
  await expectStatus(401, target.get(file, denied.accessToken));
  await target.resetPassword(user.id, password);
  const { accessToken } = await expectJson(200, target.login({ email: user.email, password }));
  const restored = await expectStatus(200, target.get(file, accessToken));
  expect(sha256(Buffer.from(await restored.arrayBuffer()))).toBe(sha256(pair.content));
  expect(await readFile(join(target.files, 'personal-admin/folder/small.txt'), 'utf8')).toBe('original');
  expect(await readFile(join(target.gallery, 'personal-admin/example.jpg'), 'utf8')).toBe('original photo');
  expect(await target.db.note.findUniqueOrThrow({ where: { id: pair.note.id } })).toMatchObject({
    content: 'original note',
  });
  expect(await target.db.backup.count()).toBe(0);

  dropReceipt = false;
  upstream = new URL(target.api).origin;
  await a.send('/incoming', pair.incomingConfig, 'POST', 409);
  const fresh = await connect(target, a, config);
  expect(fresh.incoming.id).not.toBe(incoming.id);
  expect(await fresh.run()).toHaveLength(1);
  expect(await (await connect(a, target, reverse)).run()).toHaveLength(1);
  await frozen();
}, 120_000);
