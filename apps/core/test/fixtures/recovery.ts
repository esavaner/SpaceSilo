import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import type { RecoveryStatus } from '@repo/shared/common';
import { recoveryPair } from './backup-pair';
import { createDatabase, expectJson, expectStatus, httpRequest, setupOwner } from './core';

async function replacement(tempDir: string) {
  const files = join(tempDir, 'new-files');
  const env = {
    ...process.env,
    DATABASE_URL: await createDatabase(),
    NODE_EXTRA_CA_CERTS: join(tempDir, 'cert.pem'),
    FILES_PATH: files,
    STORAGE_PATH: join(tempDir, 'new-gallery'),
    APPDATA_PATH: join(tempDir, 'new-appdata'),
    JWT_SECRET: 'new-owner-independent-secret-123456789',
  };
  const launch = () => fork(new URL('./backup-receiver.mjs', import.meta.url), [], { env, execArgv: [] });
  let child = launch();
  const ready = async () => (await once(child, 'message'))[0] + '/api';
  async function stop() {
    if (!child.connected) return;
    child.disconnect();
    await once(child, 'exit');
  }
  onTestFinished(stop);
  let api = await ready();
  const { accessToken: token } = await setupOwner(api);
  const post = (path: string, body: object = {}, status = 201) =>
    expectJson(status, httpRequest(api + '/recovery/' + path, { method: 'POST', token, body }));
  const status = (): Promise<RecoveryStatus> => expectJson(200, httpRequest(api + '/recovery', { token }));
  const wait = (phase: string | null) =>
    vi.waitFor(
      async () => {
        const { job } = await status();
        expect(job?.error ?? job?.phase ?? null).toBe(phase);
        return job!;
      },
      { timeout: 10000 }
    );
  const restart = async () => {
    await stop();
    child = launch();
    api = await ready();
  };
  const command = async (value: 'lowSpace' | 'freeSpace' | 'busy' | 'idle') => {
    child.send(value);
    await once(child, 'message');
  };
  return {
    files,
    post,
    status,
    wait,
    restart,
    command,
    write: async () => {
      for (const route of ['/gallery/scan', '/files', '/users', '/settings/media/jobs', '/backups/outgoing'])
        await expectStatus(409, httpRequest(api + route, { method: 'POST', body: {}, token }));
    },
  };
}

export async function setupRecovery() {
  const pair = await recoveryPair();
  const { destination, incoming, tempDir } = pair;
  await pair.run();
  const target = await replacement(tempDir);
  const request = (path: string, body?: object, status = body ? 201 : 200, token = destination.owner) =>
    expectJson(
      status,
      httpRequest(destination.base + '/api/recovery/' + path, { token, body, method: body ? 'POST' : 'GET' })
    );
  const dates = () => request('dates/' + incoming.id);
  const [point] = await dates();
  expect(point).toMatchObject({ source: 'Home', users: 2, shelves: 2 });
  const { backupId, snapshot, revision } = point;
  const selection = { backupId, snapshot, revision, serverUrl: destination.url };
  const { job } = await target.post('prepare', selection);
  const { id, publicKey, replacement: name } = job;
  const approval = { id, publicKey, replacement: name, backupId, snapshot, revision };
  const approve = () => request('approve', approval);
  return { ...pair, target, point, dates, request, selection, id, approval, approve };
}
