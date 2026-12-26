import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createQueryRoot } from './query-root.mjs';
import { CoreApiClient } from '../src/api/core.client';
import { ApiError } from '../src/api/_client';
import { toast } from '@repo/shared/native/toast';
import { fileTransferTask } from '../src/utils/server-file-transfer';
import { galleryTransferTask } from '../src/utils/gallery-transfer';

vi.mock('expo-file-system', () => ({ File: class {}, UploadType: { MULTIPART: 'multipart' } }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('react-i18next');

const available = async () => undefined;

const item = { serverId: 'from', shelfId: 'same', name: 'folder', uri: 'folder', isDirectory: true };
const target = { serverId: 'to', shelfId: 'same', path: '', writable: true };
const receipt = { filePath: 'folder (1)', digest: 'digest', signature: 'proof' };

function endpoints() {
  const source = {
    snapshot: vi.fn(async () => ({
      challenge: 'challenge',
      ticket: 'ticket',
      digest: 'digest',
      entries: [
        { path: '', sha256: null, size: 0 },
        { path: 'a', sha256: 'hash', size: 4 },
        { path: 'empty', sha256: null, size: 0 },
      ],
    })),
    read: vi.fn(async () => new Blob(['ab'])),
    complete: vi.fn(async () => ({ moved: true })),
  };
  const destination = {
    start: vi.fn(async () => ({ id: 'one', publicKey: 'key', maxBytes: 100 })),
    prepare: vi.fn(async () => ({ offset: 0 })),
    write: vi.fn(async ({ offset }, bytes) => ({ offset: offset + bytes.size })),
    commit: vi.fn(async () => receipt),
    local: vi.fn(async () => ({ filePath: 'local (1)' })),
  };
  return { source, destination };
}

it.each(['files', 'gallery'])(
  "relays %s using each server's credentials and keeps the cleanup ticket on the source",
  async (kind) => {
    const data = Uint8Array.from([0, 0xff, 0x80, 0x1f]);
    const path = kind === 'gallery' ? 'component-id' : 'folder/100% + ł.txt';
    const routes = [];
    vi.stubGlobal('fetch', async (url, options) => {
      const { hostname, pathname, searchParams } = new URL(url);
      expect(options.headers.Authorization).toBe('Bearer ' + hostname);
      if (pathname === '/api/server/state') return Response.json({ disabled: false, serverName: hostname });
      const part = pathname.split('/').pop();
      expect(pathname).toBe('/api/' + (['prepare', 'write'].includes(part) ? 'files' : kind) + '/transfer/' + part);
      routes.push([hostname, part]);
      if (part === 'write') {
        expect(options.headers['Content-Type']).toBe('application/octet-stream');
        expect(searchParams.get('path')).toBe(path);
        expect(new Uint8Array(await options.body.arrayBuffer())).toEqual(data);
        return Response.json({ offset: data.byteLength });
      }
      const body = JSON.parse(options.body);
      if (hostname === 'to.test') expect(options.body).not.toContain('private-ticket');
      switch (part) {
        case 'start':
          return Response.json({ id: 'one', publicKey: 'key', maxBytes: 10 });
        case 'snapshot':
          return Response.json({
            mediaId: body.mediaId,
            challenge: 'challenge',
            ticket: 'private-ticket',
            digest: 'digest',
            entries: [{ path, size: data.byteLength, sha256: 'hash' }],
          });
        case 'prepare':
          return Response.json({ offset: 0 });
        case 'read':
          if (kind === 'gallery') expect(body).toEqual({ shelfId: 'same', mediaId: 'photo', fileId: path, offset: 0 });
          return new Response(data);
        case 'commit':
          return Response.json(receipt);
        case 'complete':
          expect(body).toEqual({ ticket: 'private-ticket', signature: 'proof' });
          return Response.json({ moved: true });
        default:
          throw new Error('Unexpected request');
      }
    });
    try {
      const [source, destination] = await Promise.all(
        ['from.test', 'to.test'].map(async (host) => {
          const client = new CoreApiClient({ baseUrl: 'https://' + host, saveRefreshToken: vi.fn() });
          await client.adoptAuthResponse({
            accessToken: host,
            refreshToken: host + '-refresh',
            user: { id: host, email: 'member@' + host, role: 'user' },
          });
          await client.waitForLogin();
          return kind === 'gallery' ? client.galleryTransfer : client.fileTransfer;
        })
      );
      const task =
        kind === 'gallery'
          ? galleryTransferTask({ ...item, mediaId: 'photo', version: '2021-11-11' }, target, 'move')
          : fileTransferTask(item, target, 'move');
      await task(source, destination, new AbortController().signal, vi.fn(), available);
      expect(routes).toEqual([
        ['to.test', 'start'],
        ['from.test', 'snapshot'],
        ['to.test', 'prepare'],
        ['from.test', 'read'],
        ['to.test', 'write'],
        ['to.test', 'commit'],
        ['from.test', 'complete'],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

it('rejects a folder with an oversized file before relaying any of its content', async () => {
  const { source, destination } = endpoints();
  destination.start.mockResolvedValueOnce({ id: 'first', publicKey: 'key', maxBytes: 3 });
  const task = fileTransferTask(item, target, 'copy');
  await expect(task(source, destination, new AbortController().signal, vi.fn(), available)).rejects.toThrow(
    'api.file.tooLarge'
  );
  expect(destination.prepare).not.toHaveBeenCalled();
  expect(source.read).not.toHaveBeenCalled();
  await task(source, destination, new AbortController().signal, vi.fn(), available);
  expect(destination.start).toHaveBeenCalledTimes(2);
  expect(destination.commit).toHaveBeenCalledOnce();
});

it('resumes acknowledged bytes, reconciles a lost publication reply and retries only verified cleanup', async () => {
  const { source, destination } = endpoints();
  const task = fileTransferTask(item, target, 'move');
  const update = vi.fn();
  const check = vi.fn(available);
  const run = () => task(source, destination, new AbortController().signal, update, check);
  const offline = new Error('offline');
  destination.write.mockRejectedValueOnce(offline);
  await expect(run()).rejects.toThrow('offline');
  expect(destination.commit).not.toHaveBeenCalled();
  destination.prepare.mockImplementation(async ({ path }) => ({ offset: path === 'a' ? 2 : 0 }));
  destination.commit.mockRejectedValueOnce(offline);
  await expect(run()).rejects.toThrow('offline');
  expect(source.read.mock.calls.map(([dto]) => [dto.fileUri, dto.offset])).toEqual([
    ['folder/a', 0],
    ['folder/a', 2],
  ]);
  expect(source.complete).not.toHaveBeenCalled();
  const invalid = new ApiError(409, JSON.stringify({ statusCode: 409, message: 'api.file.verificationFailed' }));
  destination.commit.mockRejectedValueOnce(invalid);
  await expect(run()).rejects.toBe(invalid);
  expect(destination.write).toHaveBeenCalledTimes(2);
  source.complete.mockRejectedValueOnce(offline);
  await expect(run()).rejects.toThrow('offline');
  expect(update).toHaveBeenLastCalledWith({ status: 'cleaning', progress: 100, filePath: receipt.filePath });
  destination.commit.mockResolvedValueOnce({ ...receipt, digest: 'changed' });
  await expect(run()).rejects.toThrow('api.file.verificationFailed');
  expect(source.complete).toHaveBeenCalledTimes(1);
  await run();
  expect(source.complete).toHaveBeenLastCalledWith({ ticket: 'ticket', signature: 'proof' }, expect.any(AbortSignal));
  expect(source.snapshot).toHaveBeenCalledOnce();
  expect(destination.start).toHaveBeenCalledOnce();
  expect(destination.write).toHaveBeenCalledTimes(3);
  expect(destination.commit).toHaveBeenCalledTimes(5);
  expect(check).toHaveBeenCalledOnce();
  expect(update).toHaveBeenLastCalledWith({ status: 'moved' });
});

it('stops after canceling a read and never cleans up a copy', async () => {
  const { source, destination } = endpoints();
  const controller = new AbortController();
  const task = fileTransferTask(item, target, 'copy');
  const update = vi.fn();
  source.read.mockImplementationOnce(async () => {
    controller.abort();
    return new Blob(['ab']);
  });
  await expect(task(source, destination, controller.signal, update, available)).rejects.toThrow(
    'transfers.status.canceled'
  );
  expect(destination.write).not.toHaveBeenCalled();
  expect(destination.commit).not.toHaveBeenCalled();
  await task(source, destination, new AbortController().signal, update, available);
  expect(update).toHaveBeenLastCalledWith({ status: 'copied', progress: 100, filePath: receipt.filePath });
  expect(source.complete).not.toHaveBeenCalled();
});

it.each(['skip', 'cancel', 'rename'])(
  'handles a late name conflict with %s without relaying data twice',
  async (choice) => {
    const { source, destination } = endpoints();
    const task = fileTransferTask(item, target, 'move');
    const check = vi.fn(available).mockResolvedValueOnce(undefined).mockResolvedValueOnce(choice);
    const update = vi.fn();
    destination.commit.mockRejectedValueOnce(
      new ApiError(409, JSON.stringify({ statusCode: 409, message: 'api.filesUploadCollision' }))
    );
    await task(source, destination, new AbortController().signal, update, check);
    expect(check).toHaveBeenCalledTimes(2);
    expect(destination.write).toHaveBeenCalledTimes(2);
    if (choice === 'rename') {
      expect(destination.commit.mock.lastCall[0].conflict).toBe('rename');
      expect(source.complete).toHaveBeenCalledOnce();
      expect(update).toHaveBeenLastCalledWith({ status: 'moved' });
    } else {
      expect(destination.commit).toHaveBeenCalledOnce();
      expect(source.complete).not.toHaveBeenCalled();
      expect(update.mock.lastCall[0].status).toBe(choice === 'skip' ? 'skipped' : 'canceled');
    }
  }
);

async function setupQueue() {
  vi.resetModules();
  vi.clearAllMocks();
  const { source, destination } = endpoints();
  const servers = [source, destination].map((fileTransfer, i) => ({
    id: i ? 'to' : 'from',
    client: {
      account: { id: 'account' },
      fileTransfer,
      files: { checkUpload: vi.fn(async () => ({ collision: false })) },
    },
  }));
  vi.doMock('../src/providers/ServerProvider', () => ({ useServerContext: () => ({ servers, allServers: servers }) }));
  const { TransferProvider, useTransfers } = await import('../src/providers/TransferProvider');
  const { client: cache, render: mount } = createQueryRoot();
  const invalidate = vi.spyOn(cache, 'invalidateQueries');
  let queue;
  function Probe() {
    queue = useTransfers();
    return null;
  }
  const render = () => mount(createElement(TransferProvider, null, createElement(Probe)));
  await render();
  return {
    source,
    destination,
    cache,
    invalidate,
    render,
    servers,
    get queue() {
      return queue;
    },
  };
}

function expectTransferRefresh(invalidate, section, resources) {
  const keys = invalidate.mock.calls.map(([filter]) => filter.queryKey);
  for (const id of ['from', 'to']) {
    expect(keys.filter(([resource, server]) => resource === 'trash' && server === id)).toEqual([
      ['trash', id, section],
    ]);
    for (const resource of resources) expect(keys).toContainEqual([resource, id]);
  }
  invalidate.mockClear();
}

it('queues Gallery moves across servers and shelves, verifies again on cleanup retry and leaves duplicates alone', async () => {
  const state = await setupQueue();
  const { source, destination, servers, invalidate } = state;
  const entries = [
    { path: 'image', name: 'photo.jpg', size: 2, sha256: 'one', role: 'main' },
    { path: 'metadata', name: 'photo.jpg.xmp', size: 2, sha256: 'two', role: 'sidecar:xmp' },
  ];
  const snapshot = vi.fn(async ({ mediaId }) => ({
    mediaId,
    entries,
    capturedAt: '2021-11-11',
    captureDateEdited: true,
    challenge: 'challenge',
    ticket: 'private-ticket',
    digest: 'digest',
  }));
  servers[0].client.galleryTransfer = { ...source, snapshot };
  servers[1].client.galleryTransfer = { ...destination, snapshot, complete: vi.fn(async () => ({ moved: true })) };
  destination.commit.mockImplementation(async ({ mediaId }) =>
    mediaId === 'duplicate' ? { duplicate: true, filePath: 'photo.jpg' } : { ...receipt, duplicate: false }
  );
  source.complete.mockRejectedValueOnce(new Error('offline'));
  const photo = { serverId: 'from', shelfId: 'same', mediaId: 'remote', name: 'photo.jpg', version: '2021-11-11' };
  const local = { ...photo, serverId: 'to', shelfId: 'elsewhere', mediaId: 'local' };
  const items = [photo, local, { ...local, mediaId: 'duplicate' }, { ...local, shelfId: 'same' }];
  await act(async () => state.queue.enqueue({ kind: 'gallery', action: 'move', target, labels: new Map(), items }));
  expect(state.queue.jobs.map(({ status }) => status)).toEqual(['failed', 'moved', 'skipped', 'skipped']);
  expectTransferRefresh(invalidate, 'photos', ['gallery', 'albums']);
  const [first] = state.queue.jobs;
  expect(first.filePath).toBe(receipt.filePath);
  expect(source.read.mock.calls.map(([request]) => request.fileId)).toEqual(['image', 'metadata']);
  expect(destination.prepare.mock.calls.map(([request]) => request)).toEqual(
    entries.map(({ path, size, sha256 }) => ({ id: 'one', path, size, sha256 }))
  );
  expect(destination.commit.mock.calls.map(([request]) => request.localShelfId)).toEqual([
    undefined,
    'elsewhere',
    'elsewhere',
  ]);
  expect(JSON.stringify(destination.commit.mock.calls)).not.toContain('private-ticket');
  expect(servers[1].client.galleryTransfer.complete).toHaveBeenCalledOnce();
  expect(servers[1].client.files.checkUpload).not.toHaveBeenCalled();
  await act(async () => state.queue.retry(first.id));
  expect(state.queue.jobs[0].status).toBe('moved');
  expect(destination.commit).toHaveBeenCalledTimes(4);
  expect(destination.write).toHaveBeenCalledTimes(2);
  expect(source.complete).toHaveBeenCalledTimes(2);
  expect(source.complete.mock.lastCall[0]).toEqual({ ticket: 'private-ticket', signature: 'proof' });
  expectTransferRefresh(invalidate, 'photos', ['gallery', 'albums', 'album-search', 'server-gallery-stats']);
});

it('queues mixed sources, cancels individual items, refreshes both panes and never retries completed jobs', async () => {
  const state = await setupQueue();
  const { subscribeToasts } = await import('../src/lib/toast');
  const history = vi.fn();
  const stop = subscribeToasts(history);
  const { source, destination, servers, invalidate, render } = state;
  const reading = Promise.withResolvers();
  source.read.mockImplementationOnce(() => reading.promise);
  const local = { ...item, serverId: 'to' };
  const batch = {
    action: 'move',
    target,
    labels: new Map(),
    items: [item, { ...local, uri: 'sub/local', name: 'local' }, local, { ...item, uri: 'extra', name: 'extra' }],
  };
  await act(async () => state.queue.enqueue(batch));
  expect(toast.info).toHaveBeenCalledExactlyOnceWith('transfers.started', { id: state.queue.jobs[0].batchId });
  expect(history).not.toHaveBeenCalled();
  expect(state.queue.jobs.map(({ status }) => status)).toEqual(['relaying', 'queued', 'queued', 'queued']);
  const [first, second, , last] = state.queue.jobs;
  await act(async () => {
    state.queue.cancel(last.id);
    state.queue.cancel(first.id);
    reading.resolve(new Blob(['ab']));
  });
  expect(state.queue.jobs.map(({ status }) => status)).toEqual(['canceled', 'moved', 'skipped', 'canceled']);
  expectTransferRefresh(invalidate, 'files', ['files', 'file-search']);
  expect(toast.info).toHaveBeenLastCalledWith('files.moveSummary · files.skipped · transfers.stopped', {
    id: first.batchId,
  });
  stop();
  expect(history).toHaveBeenCalledExactlyOnceWith({
    tone: 'info',
    title: 'files.moveSummary · files.skipped · transfers.stopped',
    accounts: ['to:account', 'from:account'],
  });
  expect(destination.local).toHaveBeenCalledOnce();
  expect(source.complete).not.toHaveBeenCalled();
  await act(async () => {
    state.queue.retry(first.id);
    state.queue.retry(second.id);
  });
  expect(state.queue.jobs.map(({ status }) => status)).toEqual(['moved', 'moved', 'skipped', 'canceled']);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('files.moveSummary', { id: state.queue.jobs[0].batchId });
  expect(destination.local).toHaveBeenCalledOnce();
  expect(source.complete).toHaveBeenCalledOnce();
  expectTransferRefresh(invalidate, 'files', ['files', 'file-search', 'server-file-storage']);
  servers[0].client.account = { id: 'different' };
  await render();
  expect(state.queue.jobs.map(({ status }) => status)).toEqual(['moved', 'skipped']);
});

it('waits for the existing collision prompt before reading, offers no replace and cancels only the current batch', async () => {
  const state = await setupQueue();
  const { servers, destination, source } = state;
  const check = servers[1].client.files.checkUpload;
  check.mockResolvedValue({ collision: true, suggestedName: 'folder (1)', canReplace: true });
  const batch = {
    action: 'move',
    target,
    labels: new Map([
      ['from:same', 'Source'],
      ['to:same', 'Destination'],
    ]),
    items: [item, { ...item, serverId: 'to', uri: 'nested/folder' }, item, item],
  };
  await act(async () => state.queue.enqueue(batch));
  expect(check).toHaveBeenCalledWith(
    { shelfId: 'same', name: 'folder', newPath: '', isDirectory: true },
    expect.any(AbortSignal)
  );
  expect(state.queue.collision).toMatchObject({
    source: 'Source /folder',
    destination: 'Destination /',
    suggestedName: 'folder (1)',
    canReplace: false,
  });
  expect(destination.start).not.toHaveBeenCalled();
  expect(source.snapshot).not.toHaveBeenCalled();
  const choose = (choice) => act(async () => state.queue.resolveCollision(state.queue.collision.id, choice));
  await choose('skip');
  expect(state.queue.collision.source).toBe('Destination /nested/folder');
  await choose('rename');
  expect(destination.local.mock.lastCall[0].conflict).toBe('rename');
  expect(state.queue.jobs.map((job) => job.status)).toEqual(['skipped', 'moved', 'collision', 'queued']);
  await act(async () => state.queue.enqueue({ ...batch, items: [item] }));
  await choose('cancel');
  expect(state.queue.jobs.map((job) => job.status)).toEqual(['skipped', 'moved', 'canceled', 'canceled', 'collision']);
  expect(source.complete).not.toHaveBeenCalled();
  await choose('rename');
  expect(destination.commit.mock.lastCall[0].conflict).toBe('rename');
  expect(source.complete).toHaveBeenCalledOnce();
  expect(state.queue.collision).toBeNull();
});

it('releases a pending choice on disconnect and retries source cleanup without asking about its own copy', async () => {
  const state = await setupQueue();
  const { servers, render, source, destination } = state;
  const check = servers[1].client.files.checkUpload;
  check.mockResolvedValueOnce({ collision: true, canReplace: false, suggestedName: 'folder (1)' });
  await act(async () => state.queue.enqueue({ action: 'move', target, items: [item], labels: new Map() }));
  const { id } = state.queue.jobs[0];
  const account = servers[0].client.account;
  servers[0].client.account = null;
  await render();
  expect(state.queue.collision).toBeNull();
  expect(destination.start).not.toHaveBeenCalled();
  servers[0].client.account = account;
  await render();
  expect(state.queue.jobs[0].status).toBe('failed');
  source.complete.mockRejectedValueOnce(new Error('offline'));
  await act(async () => state.queue.retry(id));
  expect(toast.error.mock.lastCall[0]).toContain('transfers.cleanupPending');
  expect(state.queue.jobs[0]).toMatchObject({ status: 'failed', filePath: receipt.filePath });
  await act(async () => state.queue.retry(id));
  expect(state.queue.jobs[0].status).toBe('moved');
  expect(check).toHaveBeenCalledTimes(2);
  expect(destination.start).toHaveBeenCalledOnce();
  expect(source.snapshot).toHaveBeenCalledOnce();
});
