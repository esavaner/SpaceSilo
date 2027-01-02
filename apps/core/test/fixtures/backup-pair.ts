import type {
  BackupBrowseResponse,
  BackupResponse,
  DeleteBackupDataRequest,
  FileStorageResponse,
} from '@repo/shared/server';
import { execFileSync, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtempDisposable, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { expect, onTestFinished, vi } from 'vitest';
import { type CoreFixture, createDatabase, startCore, expectJson, httpRequest, setupAccounts } from './core';
import { seedFiles } from './storage';

const endpoints = {
  sourceServerLabel: 'Home',
  sourceServerKey: 'home',
  sourceServerBaseUrl: 'https://home.example.test',
  destinationServerLabel: 'Archive',
  destinationServerKey: 'archive',
};

export function incomingBackup(prisma: CoreFixture['prisma'], createdById: string, id: string, unlinked: boolean) {
  return prisma.backup.create({
    data: {
      ...endpoints,
      destinationServerBaseUrl: 'https://archive.test',
      id,
      pairId: randomUUID(),
      createdById,
      unlinked,
      direction: 'incoming',
      pending: false,
      publicKey: 'fixture',
      schedule: '0 1 * * *',
    },
  });
}

export function backupRequests(api: string, owner: string) {
  return async (path: string, body?: object, method = 'POST', status = method === 'POST' ? 201 : 200) => {
    return expectJson(status, httpRequest(api + '/backups' + path, { token: owner, method, body }));
  };
}

async function signIn(base: string) {
  const api = base + '/api';
  const { userId: adminId, owner, token } = await setupAccounts(api, 'admin');
  const send = backupRequests(api, owner);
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
  return { base, adminId, owner, token, send, usage, cached };
}

export async function startReceiver(cleanup: AsyncDisposableStack) {
  const { path: tempDir } = cleanup.use(await mkdtempDisposable(join(tmpdir(), 'stowfinch-archive-')));
  const storage = join(tempDir, 'receiver-storage');
  const env = {
    ...process.env,
    DATABASE_URL: await createDatabase(),
    STORAGE_PATH: storage,
    FILES_PATH: join(tempDir, 'receiver-files'),
    APPDATA_PATH: join(tempDir, 'receiver-data'),
    JWT_SECRET: 'separate-receiver-runtime-secret-for-tests',
  };
  const launch = (port = '0', origin = '') =>
    fork(new URL('./backup-receiver.mjs', import.meta.url), [port], {
      env: { ...env, CORS_ORIGINS: origin },
      execArgv: [],
    });
  let receiver = launch();
  async function stop() {
    if (!receiver.connected) return;
    receiver.disconnect();
    await once(receiver, 'exit');
  }
  cleanup.defer(stop);
  const ready = () =>
    Promise.race([
      once(receiver, 'message'),
      once(receiver, 'exit').then(() => {
        throw new Error('Receiver stopped');
      }),
    ]);
  const [base] = await ready();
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
    recoveryReads: 0,
    dropRecoveryAt: 0,
    stallRecoveryAt: 0,
    holdRecovery: undefined as Promise<void> | undefined,
    dropWrite: false,
    afterWrite: undefined as (() => Promise<void>) | undefined,
    dropCommit: false,
    holdCommit: undefined as Promise<void> | undefined,
    stalledClosed: false,
    dropStatus: false,
    statusChecks: 0,
    stallWrite: false,
    holdRestore: undefined as Promise<void> | undefined,
    tamper: false,
    bytes: 0,
    ready: undefined as IncomingHttpHeaders | undefined,
  };
  const proxy = createServer({ cert: ca, key: await readFile(key) }, async (req, res) => {
    if (state.offline) return res.destroy();
    const op = req.headers['x-backup-op'];
    if (op === 'snapshot.commit' && state.holdCommit) {
      const hold = state.holdCommit;
      state.holdCommit = undefined;
      await hold;
    }
    if (op === 'read' && ++state.recoveryReads === state.dropRecoveryAt) return res.destroy();
    if (op === 'read' && state.recoveryReads === state.stallRecoveryAt) return;
    if (op === 'read' && state.holdRecovery) await state.holdRecovery;
    if (op === 'snapshot.status') {
      state.statusChecks++;
      if (state.dropStatus) return res.destroy();
    }
    if (op === 'ready') state.ready = req.headers;
    if (op === 'snapshot.write')
      state.bytes += Number(req.headers['content-length']) - Number(req.headers['x-backup-length']);
    const upstream = request(base + req.url, { method: req.method, headers: req.headers }, (response) => {
      if (state.afterWrite && op === 'snapshot.write') {
        const change = state.afterWrite;
        state.afterWrite = undefined;
        void change().then(
          () => {
            res.writeHead(response.statusCode!, response.headers);
            response.pipe(res);
          },
          () => res.destroy()
        );
        return;
      }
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
        res.once('close', () => (state.stalledClosed = true));
        response.resume();
        return;
      }
      if (state.tamper) response.headers['x-backup-signature'] = 'incorrect';
      if ((state.dropWrite && op === 'snapshot.write') || (state.dropCommit && op === 'snapshot.commit')) {
        if (op === 'snapshot.write') state.dropWrite = false;
        else state.dropCommit = false;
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
    tempDir,
    stop,
    async restart(origin?: string, trust?: string) {
      await stop();
      if (trust) Object.assign(env, { NODE_EXTRA_CA_CERTS: trust });
      receiver = launch(new URL(base).port, origin);
      await ready();
    },
    async command(
      command:
        | 'blockPruning'
        | 'deferPruning'
        | 'retry'
        | 'expireRecovery'
        | number
        | { freeMiB: number }
        | 'interruptCharge'
        | 'interruptPurge'
    ) {
      receiver.send(command);
      await once(receiver, 'message');
    },
    state,
    storage,
    url: 'https://127.0.0.1:' + address.port,
    trust: () => setDefaultCACertificates([...original, ca]),
  };
}

export async function startPair() {
  const cleanup = new AsyncDisposableStack();
  onTestFinished(() => cleanup.disposeAsync());
  const fixture = await startCore();
  const { prisma } = fixture;
  const source = await signIn(fixture.baseUrl);
  const destination = await startReceiver(cleanup);
  const { state, storage } = destination;
  const config = {
    schedule: '0 1 1 1 *',
    copyFiles: true,
    copyPhotos: true,
    copyNotes: true,
    ...endpoints,
    destinationServerBaseUrl: destination.url,
  };
  const outgoing: BackupResponse = await source.send('/outgoing', config);
  const target = '/' + outgoing.id;
  const incomingConfig = { ...config, pairId: outgoing.pairId, publicKey: outgoing.publicKey };
  const incoming: BackupResponse = await destination.send('/incoming', incomingConfig);
  const remote = '/' + incoming.id;
  const confirm = { publicKey: incoming.publicKey };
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
  const directory = join(storage, '_backups', incoming.id);
  const metadataBytes = async (id: string) => {
    const sizes = await Promise.all(
      ['manifest.ndjson', 'stats.json', 'notes/manifest.json'].map((name) => stat(join(directory, id, name)))
    );
    return sizes.reduce((sum, file) => sum + file.size, 0);
  };
  const large = (snapshot: string) => join(directory, snapshot, 'files', 'personal-admin', 'folder', 'large.bin');
  const inventory = () => destination.send(remote + '/browse', {});
  const removeSnapshot = async (
    id: string,
    status = 200,
    { revision, confirmLastComplete }: Partial<DeleteBackupDataRequest> = {}
  ) =>
    destination.send(
      remote + '/snapshots/' + id,
      { revision: revision ?? (await inventory()).revision, confirmLastComplete },
      'DELETE',
      status
    );
  async function run() {
    await source.send(target + '/trigger', {});
    const result = await wait();
    expect(result.lastError).toBeNull();
    return result;
  }
  const peers = { source, destination, state, config, outgoing, target, incoming, incomingConfig, remote, confirm };
  const snapshots = { browse, restore, directory, metadataBytes, large, inventory, removeSnapshot };
  return { ...fixture, ...peers, ...snapshots, read, wait, run };
}

export async function pairedBackup() {
  const pair = await startPair();
  const { destination, source, target, confirm, tempDir, prisma } = pair;
  destination.trust();
  await source.send(target, confirm, 'PATCH');
  const folder = join(tempDir, 'files', 'personal-admin', 'folder');
  const photo = join(tempDir, 'storage', 'personal-admin', 'example.jpg');
  const content = Buffer.alloc(5 * 1024 * 1024, 17);
  await seedFiles(folder, { 'large.bin': content, 'small.txt': 'original' });
  await writeFile(photo, 'original photo');
  await writeFile(photo + '.xmp', 'sidecar');
  const note = await prisma.note.create({
    data: { shelfId: 'personal-admin', ownerId: source.adminId, content: 'original note' },
  });
  return { ...pair, folder, photo, content, note };
}

export async function recoveryPair() {
  const pair = await pairedBackup();
  const approve = async (settings: object) => {
    await pair.destination.send(pair.remote, settings, 'PATCH');
    await pair.source.send(pair.target, settings, 'PATCH');
  };
  await approve({ entireLibrary: true, daily: 0, weekly: 0, monthly: 0, schedule: '0 2 * * *' });
  const list = async () => (await pair.source.send('', undefined, 'GET'))[0];
  expect(await list()).toMatchObject({ recoveryWarning: 'missing' });
  return { ...pair, approve, list };
}
