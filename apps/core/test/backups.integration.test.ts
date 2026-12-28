import type { BackupBrowseResponse, BackupResponse, FileStorageResponse } from '@repo/shared/server';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { type CoreFixture, startCore, expectJson, httpRequest, importBuilt, setupAccounts } from './core-fixture';

async function signIn(base: string) {
  const api = base + '/api';
  const { userId: adminId, owner, token } = await setupAccounts(api, 'admin');
  async function send(path: string, body?: object, method = 'POST', status = method === 'POST' ? 201 : 200) {
    return expectJson(status, httpRequest(api + '/backups' + path, { token: owner, method, body }));
  }
  const cached = async () => (await expectJson(200, httpRequest(api + '/files/storage', { token }))).backups;
  const usage = async () => {
    const scan: FileStorageResponse = await expectJson(
      201,
      httpRequest(api + '/files/storage', { token: owner, method: 'POST' })
    );
    expect(scan.shelves).toBeInstanceOf(Array);
    expect(scan.backups).toBeDefined();
    return vi.waitFor(
      async () => {
        const response = await cached();
        expect(response.status).toBe('ready');
        return response.usage;
      },
      { timeout: 5000 }
    );
  };
  return { adminId, send, usage, cached };
}

async function startReceiver(fixture: CoreFixture, cleanup: AsyncDisposableStack) {
  const { tempDir, prisma } = fixture;
  await prisma.$executeRawUnsafe('CREATE DATABASE receiver');
  const db = new URL(process.env.DATABASE_URL!);
  db.pathname = '/receiver';
  const storage = join(tempDir, 'receiver-storage');
  const env = {
    ...process.env,
    DATABASE_URL: db.href,
    STORAGE_PATH: storage,
    FILES_PATH: join(tempDir, 'receiver-files'),
    APPDATA_PATH: join(tempDir, 'receiver-data'),
    JWT_SECRET: 'separate-receiver-runtime-secret-for-tests',
  };
  const shared = fileURLToPath(new URL('../../shared', import.meta.url));
  execFileSync(process.execPath, [join(shared, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    env,
    cwd: shared,
    stdio: 'pipe',
  });
  const receiver = fork(new URL('./backup-receiver.mjs', import.meta.url), { env, execArgv: [] });
  cleanup.defer(async () => {
    if (!receiver.connected) return;
    receiver.disconnect();
    await once(receiver, 'exit');
  });
  const [base] = await Promise.race([
    once(receiver, 'message'),
    once(receiver, 'exit').then(() => {
      throw new Error('Receiver stopped');
    }),
  ]);
  const destination = await signIn(base);

  // Terminate TLS as in production. Inject dropped responses here without changing either service.
  const key = join(tempDir, 'key.pem');
  const cert = join(tempDir, 'cert.pem');
  const gitOpenSSL = join(process.env.ProgramFiles ?? '', 'Git', 'usr', 'bin', 'openssl.exe');
  execFileSync(
    existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'pipe' }
  );
  const ca = await readFile(cert, 'utf8');
  const original = getCACertificates();
  cleanup.defer(() => setDefaultCACertificates(original));
  const state = {
    offline: false,
    dropWrite: false,
    stallWrite: false,
    holdRestore: undefined as Promise<void> | undefined,
    tamper: false,
    bytes: 0,
    ready: undefined as IncomingHttpHeaders | undefined,
  };
  const proxy = createServer({ cert: ca, key: await readFile(key) }, (req, res) => {
    if (state.offline) return res.destroy();
    const op = req.headers['x-backup-op'];
    if (op === 'ready') state.ready = req.headers;
    if (op === 'snapshot.write')
      state.bytes += Number(req.headers['content-length']) - Number(req.headers['x-backup-length']);
    const upstream = request(base + req.url, { method: req.method, headers: req.headers }, (response) => {
      if (state.holdRestore && op === 'restore.entries') {
        const hold = state.holdRestore;
        state.holdRestore = undefined;
        void hold.then(() => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        });
        return;
      }
      if (state.stallWrite && op === 'snapshot.write') {
        state.stallWrite = false;
        response.resume();
        return;
      }
      if (state.tamper) response.headers['x-backup-signature'] = 'incorrect';
      if (state.dropWrite && op === 'snapshot.write') {
        state.dropWrite = false;
        response.resume();
        return res.destroy();
      }
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  cleanup.defer(() => {
    proxy.close();
    proxy.closeAllConnections();
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  return {
    ...destination,
    state,
    storage,
    base,
    url: 'https://127.0.0.1:' + address.port,
    trust: () => setDefaultCACertificates([...original, ca]),
  };
}

it('lets owners pair two cores, resume a failed HTTPS run, restore retained data and unlink safely', async () => {
  await using cleanup = new AsyncDisposableStack();
  const fixture = await startCore();
  const { app, tempDir, prisma } = fixture;
  const source = await signIn(fixture.baseUrl);
  const destination = await startReceiver(fixture, cleanup);
  const { state, storage } = destination;
  const config = {
    schedule: '0 1 1 1 *',
    copyFiles: true,
    copyPhotos: true,
    copyNotes: true,
    sourceServerLabel: 'Home',
    sourceServerKey: 'home',
    sourceServerBaseUrl: 'https://home.example.test',
    destinationServerLabel: 'Archive',
    destinationServerKey: 'archive',
    destinationServerBaseUrl: destination.url,
  };
  const outgoing: BackupResponse = await source.send('/outgoing', config);
  const target = '/' + outgoing.id;
  const incomingConfig = { ...config, pairId: outgoing.pairId, publicKey: outgoing.publicKey };
  const incoming: BackupResponse = await destination.send('/incoming', incomingConfig);
  const remote = '/' + incoming.id;
  expect(await destination.send('/incoming', incomingConfig)).toMatchObject({ id: incoming.id });
  const confirm = { publicKey: incoming.publicKey };
  // Unknown CA, mismatched approval and offline peer all leave the source pending.
  await source.send(target, confirm, 'PATCH', 503);
  destination.trust();
  await source.send(target, { ...confirm, copyNotes: false }, 'PATCH', 503);
  state.offline = true;
  await source.send(target, confirm, 'PATCH', 503);
  await source.send(target + '/trigger', {}, 'POST', 409);
  state.offline = false;
  state.tamper = true;
  await source.send(target, confirm, 'PATCH', 503);
  expect((await prisma.backup.findUniqueOrThrow({ where: { id: outgoing.id } })).pending).toBe(true);
  state.tamper = false;
  expect(await source.send(target, confirm, 'PATCH')).toMatchObject({ pending: false, nextRunAt: expect.any(String) });
  expect(await source.send(target, confirm, 'PATCH')).toMatchObject({ pending: false });

  const folder = join(tempDir, 'files', 'personal-admin', 'folder');
  const photo = join(tempDir, 'storage', 'personal-admin', 'example.jpg');
  await mkdir(folder, { recursive: true });
  const content = Buffer.alloc(5 * 1024 * 1024, 17);
  await writeFile(join(folder, 'large.bin'), content);
  await writeFile(join(folder, 'small.txt'), 'original');
  await writeFile(photo, 'original photo');
  await writeFile(photo + '.xmp', 'sidecar');
  const note = await prisma.note.create({
    data: { shelfId: 'personal-admin', ownerId: source.adminId, content: 'original note' },
  });
  const read = () => prisma.backup.findUniqueOrThrow({ where: { id: outgoing.id } });
  const wait = async () =>
    vi.waitFor(
      async () => {
        const row = await read();
        expect(row.running).toBe(false);
        return row;
      },
      { timeout: 15_000 }
    );
  const browse = (body: object = {}): Promise<BackupBrowseResponse> => source.send(target + '/browse', body);
  const restore = (snapshot: string, path: string, notes = 'merge') =>
    source.send(target + '/restore', { snapshot, path, notes });

  state.dropWrite = true;
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ lastError: 'api.backup.peer', runCount: 0 });
  expect((await browse()).snapshots).toHaveLength(0);
  expect(state.bytes).toBeGreaterThan(0);
  expect(await destination.cached()).toEqual({ status: 'unmeasured', usage: null });
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ lastError: null, runCount: 1, lastStats: { totalCount: 5 } });
  expect(state.bytes).toBeLessThan(content.length + 4096);
  expect(await readdir(join(tempDir, 'appdata', 'backup-exports'))).toEqual([]);
  const first = (await browse()).snapshots[0].id;
  if (!first) throw new Error('Missing first snapshot ID');
  const directory = join(storage, '_backups', incoming.id);
  const metadataBytes = async (id: string) => {
    const sizes = await Promise.all(
      ['manifest.ndjson', 'stats.json', 'notes/manifest.json'].map((name) => stat(join(directory, id, name)))
    );
    return sizes.reduce((sum, file) => sum + file.size, 0);
  };
  const sharedBytes = content.length + 'original photo'.length + 'sidecar'.length;
  const noteBytes = (await stat(join(directory, first, 'notes', 'data', note.id + '.json'))).size;
  const firstBytes = sharedBytes + 'original'.length + noteBytes + (await metadataBytes(first));
  expect(await destination.cached()).toMatchObject({ status: 'stale', usage: { bytes: 0 } });
  expect(await destination.usage()).toMatchObject({ bytes: firstBytes, count: 8 });
  expect(await source.usage()).toMatchObject({ bytes: 0, count: 0 });
  const large = (snapshot: string) => join(directory, snapshot, 'files', 'personal-admin', 'folder', 'large.bin');
  expect((await readFile(large(first))).equals(content)).toBe(true);
  expect(await readFile(join(directory, first, 'photos', 'personal-admin', 'example.jpg.xmp'), 'utf8')).toBe('sidecar');
  expect((await browse({ snapshot: first, path: 'files/personal-admin/folder' })).entries).toHaveLength(2);

  const replay = await fetch(destination.base + '/api/backups/peer', {
    method: 'POST',
    headers: state.ready as Record<string, string>,
    body: '{}',
  });
  expect(replay.status).toBe(403);
  const change = { active: false, daily: 1, weekly: 0, monthly: 0 };
  await destination.send(remote, change, 'PATCH');
  state.offline = true;
  await source.send(target, change, 'PATCH', 503);
  expect((await read()).active).toBe(true);
  state.offline = false;
  await source.send(target + '/trigger', {});
  expect((await wait()).lastError).toBe('api.backup.peer');
  expect(await source.send(target, change, 'PATCH')).toMatchObject({ active: false, nextRunAt: null });

  await unlink(join(folder, 'small.txt'));
  await prisma.note.delete({ where: { id: note.id } });
  state.bytes = 0;
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ runCount: 2, lastError: null });
  const [second, previous] = (await browse()).snapshots;
  if (!second.id) throw new Error('Missing second snapshot ID');
  expect(previous.id).toBe(first);
  expect(state.bytes).toBeLessThan(512);
  expect((await stat(large(second.id))).ino).toBe((await stat(large(first))).ino);
  const secondMetadata = await metadataBytes(second.id);
  expect(await destination.cached()).toMatchObject({ status: 'stale', usage: { bytes: firstBytes } });
  expect(await destination.usage()).toMatchObject({ bytes: firstBytes + secondMetadata, count: 11 });
  expect(await restore(first, 'files/personal-admin/folder')).toEqual({ restored: 1, skipped: 1 });
  expect(await readFile(join(folder, 'small.txt'), 'utf8')).toBe('original');
  expect(await restore(first, 'notes')).toEqual({ restored: 1, skipped: 0 });
  await prisma.note.update({ where: { id: note.id }, data: { content: 'updated' } });
  expect(await restore(first, 'notes')).toEqual({ restored: 0, skipped: 1 });
  expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('updated');
  expect(await restore(first, 'notes', 'replace')).toEqual({ restored: 1, skipped: 0 });
  expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('original note');
  await unlink(join(folder, 'large.bin'));
  expect(await restore(first, 'files/personal-admin/folder/large.bin')).toEqual({ restored: 1, skipped: 0 });
  expect((await readFile(join(folder, 'large.bin'))).equals(content)).toBe(true);

  const metadata = join(directory, first, 'stats.json');
  const saved = await readFile(metadata);
  await writeFile(metadata, '{');
  const damaged = await browse();
  expect(damaged.snapshots).toMatchObject([second, { id: first, damage: 'metadata', createdAt: null }]);
  expect(await destination.send(remote + '/browse', {})).toMatchObject(damaged);
  await source.send(target + '/restore', { snapshot: first, path: '', notes: 'merge' }, 'POST', 409);
  await unlink(join(folder, 'large.bin'));
  expect(await restore(second.id, 'files/personal-admin/folder/large.bin')).toEqual({ restored: 1, skipped: 0 });
  expect((await readFile(join(folder, 'large.bin'))).equals(content)).toBe(true);
  await writeFile(metadata, saved);

  const { BackupRunner } = await importBuilt('services/backup-runner.service');
  const runner = app.get(BackupRunner);
  await prisma.backup.update({ where: { id: outgoing.id }, data: { running: true, lastRunAt: new Date(0) } });
  using find = vi.spyOn(prisma.backup, 'findMany').mockRejectedValueOnce(new Error('Offline'));
  await runner.poll();
  expect((await read()).running).toBe(true);
  find.mockRestore();
  await runner.poll();
  expect(await read()).toMatchObject({ running: false, lastError: 'api.backup.interrupted' });

  state.stallWrite = true;
  await source.send(target + '/trigger', {});
  await vi.waitFor(() => expect(state.stallWrite).toBe(false), { timeout: 5000 });
  const inventory = () => destination.send(remote + '/browse', {});
  const removeSnapshot = async (id: string, status = 200, revision?: string) =>
    destination.send(
      remote + '/snapshots/' + id,
      { revision: revision ?? (await inventory()).revision },
      'DELETE',
      status
    );
  await removeSnapshot(first, 409);
  await source.send(target + '/trigger', {}, 'POST', 409);
  {
    using clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 25 * 60 * 60_000);
    await runner.poll();
  }
  expect(await wait()).toMatchObject({ lastError: 'api.backup.timeout', runCount: 2 });
  expect((await browse()).snapshots).toHaveLength(2);
  await destination.send(remote, { active: true }, 'PATCH');
  await source.send(target, { active: true }, 'PATCH');
  await prisma.backup.update({ where: { id: outgoing.id }, data: { nextRunAt: new Date(0) } });
  await Promise.all([runner.poll(), runner.poll()]);
  expect(await wait()).toMatchObject({ runCount: 3, lastError: null });
  expect((await read()).nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  const retained = (await browse()).snapshots;
  expect(retained).toHaveLength(2);
  expect(existsSync(large(first))).toBe(false);
  expect(existsSync(large(second.id))).toBe(true);
  const third = retained[0].id!;
  // The restored large file is a new copy. Only the photo and sidecar are still shared.
  const retainedBytes =
    sharedBytes + secondMetadata + content.length + 'original'.length + noteBytes + (await metadataBytes(third));
  expect(await destination.usage()).toMatchObject({ bytes: retainedBytes, count: 12 });

  const release = Promise.withResolvers<void>();
  state.holdRestore = release.promise;
  const restoring = restore(third, 'files/personal-admin/folder');
  try {
    await vi.waitFor(() => expect(state.holdRestore).toBeUndefined(), { timeout: 5000 });
    await removeSnapshot(third, 409);
  } finally {
    release.resolve();
  }
  await restoring;
  const { revision } = await inventory();
  await source.send(target + '/snapshots/' + third, { revision }, 'DELETE', 403);
  await destination.send(remote + '/retained', { revision }, 'DELETE', 409);
  expect(await destination.cached()).toMatchObject({ status: 'ready' });
  await removeSnapshot(third);
  expect(await destination.cached()).toMatchObject({ status: 'stale' });
  expect((await inventory()).snapshots).toEqual([second]);
  expect((await destination.send('', undefined, 'GET'))[0]).toMatchObject({ stats: { totalCount: 3 } });
  await removeSnapshot(second.id, 409, revision);
  await removeSnapshot(third, 200, revision);
  expect((await readFile(large(second.id))).equals(content)).toBe(true);
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ runCount: 4, lastError: null });
  const fourth = (await inventory()).snapshots[0].id;
  const photoIn = (id: string) => join(directory, id, 'photos', 'personal-admin', 'example.jpg');
  expect((await stat(photoIn(fourth))).ino).toBe((await stat(photoIn(second.id))).ino);
  await removeSnapshot(second.id);
  expect(await readFile(photoIn(fourth), 'utf8')).toBe('original photo');
  await removeSnapshot(fourth);
  expect((await destination.send('', undefined, 'GET'))[0]).toMatchObject({ stats: null, lastSuccessAt: null });
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
  state.bytes = 0;
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ runCount: 5, lastError: null });
  expect(state.bytes).toBeGreaterThan(content.length);
  const fifth = (await inventory()).snapshots[0].id;
  await source.send(target + '/trigger', {});
  expect(await wait()).toMatchObject({ runCount: 6, lastError: null });
  const sixth = (await inventory()).snapshots[0].id;

  await destination.send(remote, undefined, 'DELETE');
  await source.send(target + '/browse', {}, 'POST', 503);
  expect((await inventory()).snapshots).toHaveLength(2);
  for (let i = 0; i < 2; i++) {
    await destination.send(remote, undefined, 'DELETE');
    await source.send(target, undefined, 'DELETE');
  }
  expect((await inventory()).snapshots).toHaveLength(2);
  const again = await source.send('/outgoing', config);
  const pair = await destination.send('/incoming', { ...config, pairId: again.pairId, publicKey: again.publicKey });
  expect(pair.id).not.toBe(incoming.id);
  expect(existsSync(large(fifth))).toBe(true);
  const bytes = (await destination.usage()).bytes;
  await rename(join(directory, sixth), join(directory, '.removing'));
  expect((await destination.usage()).bytes).toBeLessThan(bytes);
  await rename(join(directory, '.removing'), join(directory, sixth));
  await removeSnapshot(fifth);
  expect((await inventory()).snapshots).toMatchObject([{ id: sixth }]);
  expect((await readFile(large(sixth))).equals(content)).toBe(true);
  await destination.usage();
  await destination.send(remote + '/retained', { revision: (await inventory()).revision }, 'DELETE');
  expect(await destination.cached()).toMatchObject({ status: 'stale' });
  expect(existsSync(directory)).toBe(false);
  expect((await destination.send('', undefined, 'GET')).map((row: BackupResponse) => row.id)).toEqual([pair.id]);
  expect(await readFile(photo, 'utf8')).toBe('original photo');
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
}, 120_000);
