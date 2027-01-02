import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import type { RecoveryStatus } from '@repo/shared/common';
import { recoveryPair } from './backup-pair';
import { createDatabase, databaseClient, expectJson, expectStatus, httpRequest, setupOwner, sha256 } from './core';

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
  const db = databaseClient(env.DATABASE_URL);
  onTestFinished(() => db.$disconnect());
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
    db,
    gallery: env.STORAGE_PATH,
    get: (route: string, access = token) => httpRequest(api + route, { token: access }),
    resetPassword: (userId: string, password: string) =>
      expectStatus(200, httpRequest(api + '/users/' + userId, { token, method: 'PATCH', body: { password } })),
    login: (body: object) => httpRequest(api + '/auth/login', { body, method: 'POST' }),
    files,
    post,
    status,
    wait,
    restart,
    command,
    write: async () => {
      for (const route of [
        '/gallery/scan',
        '/gallery/device-media/upload',
        '/files',
        '/users',
        '/settings/media/jobs',
        '/backups/outgoing',
      ])
        await expectStatus(409, httpRequest(api + route, { method: 'POST', body: {}, token }));
    },
  };
}

export async function setupRecovery(
  seed?: (
    pair: Awaited<ReturnType<typeof recoveryPair>>,
    target: Awaited<ReturnType<typeof replacement>>
  ) => Promise<void>
) {
  const pair = await recoveryPair();
  const { destination, incoming, tempDir } = pair;
  const target = await replacement(tempDir);
  await seed?.(pair, target);
  await pair.run();
  const request = (path: string, body?: object, status = body ? 201 : 200, token = destination.owner) =>
    expectJson(
      status,
      httpRequest(destination.base + '/api/recovery/' + path, { token, body, method: body ? 'POST' : 'GET' })
    );
  const dates = () => request('dates/' + incoming.id);
  const [point] = await dates();
  if (!seed) expect(point).toMatchObject({ source: 'Home', users: 2, shelves: 2 });
  const { backupId, snapshot, revision } = point;
  const selection = { backupId, snapshot, revision, serverUrl: destination.url };
  const { job } = await target.post('prepare', selection);
  const { id, publicKey, replacement: name } = job;
  const approval = { id, publicKey, replacement: name, backupId, snapshot, revision };
  const approve = () => request('approve', approval);
  return { ...pair, target, point, dates, request, selection, id, approval, approve };
}

export async function recoverAlbums(originalName = 'before-rename.jpg') {
  const pair = await setupRecovery(async ({ prisma, source }) => {
    const shelfId = 'personal-admin';
    const ownerId = source.adminId;
    const path = shelfId + '/example.jpg';
    const hash = sha256('original photo');
    await prisma.media.create({
      data: {
        id: 'shot',
        ownerId,
        shelfId,
        path,
        hash,
        stemKey: 'example',
        files: { create: { path, hash, originalName, size: 14, displayable: true } },
      },
    });
    await prisma.album.createMany({
      data: Array.from({ length: 129 }, (_, i) => ({ id: 'album-' + i, ownerId, shelfId, name: 'Album ' + i })),
    });
    await prisma.$executeRaw`INSERT INTO "_AlbumToMedia" ("A","B") SELECT id, 'shot' FROM "Album"`;
  });
  await pair.target.post(pair.id + '/start', await pair.approve());
  await pair.target.wait('staged');
  return pair;
}
