import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';

async function setupQueue() {
  vi.resetModules();
  const upload = vi.fn(async () => {});
  const createFile = vi.fn(async () => ({ file: { name: 'file.txt' } }));
  const client = {
    account: { id: 'alice' },
    files: { checkUpload: async () => ({ collision: false }), createFile },
    photo: { uploadFile: vi.fn(async (_shelfId, file) => ({ id: file.name })) },
    album: { addPhotos: vi.fn(async (id, { photoIds }) => ({ id, shelfId: 'private', photoIds })) },
    notifications: { upload },
  };
  const server = { id: 'a', label: 'Home', client };
  const queryClient = { invalidateQueries: vi.fn() };
  const toast = { info: vi.fn(), success: vi.fn(), warning: vi.fn() };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [server] }) }));
  vi.doMock('@tanstack/react-query', () => ({ useQueryClient: () => queryClient }));
  const recordToast = vi.fn();
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  const { subscribeToasts } = await import('@/lib/toast');
  const root = createTestRoot(subscribeToasts(recordToast));
  vi.doMock('react-i18next');
  const { FileUploadProvider, useFileUpload } = await import('@/providers/FileUploadProvider');
  let queue;
  await root.renderHook(() => {
    queue = useFileUpload();
  }, FileUploadProvider)();
  const target = { serverId: server.id, shelfId: 'private', path: 'private', kind: 'file' };
  return { client, createFile, queryClient, queue: () => queue, recordToast, server, target, toast, upload };
}

it('keeps four independent Files uploads busy and cancels individual transfers or the whole queue', async () => {
  const { createFile, queue, target, upload } = await setupQueue();
  const transfers = new Map();
  createFile.mockImplementation(({ name }, _file, { signal, onProgress }) => {
    const pending = Promise.withResolvers();
    transfers.set(name, { ...pending, signal, onProgress });
    signal.addEventListener('abort', () => pending.reject(signal.reason));
    return pending.promise;
  });
  const files = ['a.txt', 'A (1).txt', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name }));
  await act(async () => queue().startUploads(files, target));
  expect([...transfers.keys()]).toEqual(['a.txt', 'b', 'c', 'd']);
  await act(async () => transfers.get('c').onProgress({ loaded: 1, total: 4 }));
  expect(queue().items[3].progress).toBe(25);
  const snapshot = queue().items;
  await act(async () => transfers.get('c').onProgress({ loaded: 251, total: 1000 }));
  expect(queue().items).toBe(snapshot);
  await act(async () => queue().cancelItem(queue().items[2].id));
  expect(transfers.get('b').signal.aborted).toBe(true);
  expect(transfers.has('e')).toBe(true);
  expect(transfers.has('A (1).txt')).toBe(false);
  await act(async () => transfers.get('a.txt').resolve({ file: { name: 'a.txt' } }));
  expect(transfers.has('A (1).txt')).toBe(true);
  expect(transfers.has('f')).toBe(false);
  await act(async () => queue().cancelRemaining());
  expect([...transfers.values()].filter(({ signal }) => !signal.aborted)).toHaveLength(1);
  expect(upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ uploaded: 1, canceled: 6 }));
});

it('tracks appended batches and ignores late progress once the queue has been replaced', async () => {
  const { createFile, queue, target } = await setupQueue();
  const first = Promise.withResolvers();
  createFile.mockReturnValueOnce(first.promise);
  await act(async () => queue().startUploads([{ name: 'first' }], target));
  const { onProgress } = createFile.mock.calls[0][2];
  await act(async () => queue().startUploads([{ name: 'second' }], target));
  await act(async () => first.resolve({ file: { name: 'first' } }));
  expect(queue().items.map((item) => item.status)).toEqual(['uploaded', 'uploaded']);
  await act(async () => queue().startUploads([{ name: 'third' }], target));
  await act(async () => onProgress({ loaded: 1, total: 2 }));
  expect(queue().items).toMatchObject([{ status: 'uploaded', progress: 100 }]);
});

it('keeps an immediate retry queued until the canceled transfer has settled', async () => {
  const { createFile, queue, target } = await setupQueue();
  const canceled = Promise.withResolvers();
  createFile.mockImplementationOnce(() => canceled.promise);
  await act(async () => queue().startUploads([{ name: 'first' }, { name: 'second' }], target));
  const { id } = queue().items[0];
  await act(async () => queue().cancelItem(id));
  await act(async () => queue().retryItem(id));
  expect(createFile).toHaveBeenCalledTimes(2);
  await act(async () => canceled.reject(new Error('Stopped')));
  expect(createFile).toHaveBeenCalledTimes(3);
  expect(queue().items.map((item) => item.status)).toEqual(['uploaded', 'uploaded']);
});

it('overlaps two gallery uploads while keeping each photo ahead of its companions', async () => {
  const { client, queue, target } = await setupQueue();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const send = client.photo.uploadFile;
  send.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
  const files = ['a.RAF', 'a.jpg.xmp', 'A.JPG', 'a.mov', 'b.jpg', 'c.jpg'].map((name) => ({ name }));
  const names = () => send.mock.calls.map((call) => call[2]);
  await act(async () => queue().startUploads(files, { ...target, kind: 'gallery', albumId: 'album' }));
  expect(names()).toEqual(['A.JPG', 'b.jpg']);
  await act(async () => second.resolve({ id: 'b' }));
  expect(names()).toEqual(['A.JPG', 'b.jpg', 'c.jpg']);
  expect(client.album.addPhotos).not.toHaveBeenCalled();
  await act(async () => first.resolve({ id: 'a' }));
  expect(names()).toEqual(['A.JPG', 'b.jpg', 'c.jpg', 'a.mov', 'a.RAF', 'a.jpg.xmp']);
  expect(client.album.addPhotos).toHaveBeenCalledOnce();
});

it('keeps collision prompts in order when later preflights finish first', async () => {
  const { client, queue, target } = await setupQueue();
  const first = Promise.withResolvers();
  client.files.checkUpload = async ({ name }) => (name === 'a' ? first.promise : { collision: true });
  const files = ['a', 'b', 'c'].map((name) => ({ name }));
  await act(async () => queue().startUploads(files, target));
  expect(queue().collision).toBeNull();
  await act(async () => first.resolve({ collision: true }));
  expect(queue().collision.name).toBe('a');
  await act(async () => queue().cancelItem(queue().items[1].id));
  await act(async () => queue().resolveCollision(queue().collision.id, 'skip'));
  expect(queue().collision.name).toBe('c');
  await act(async () => queue().resolveCollision(queue().collision.id, 'skip'));
  expect(queue().items.map((item) => item.status)).toEqual(['skipped', 'canceled', 'skipped']);
});

it('holds the RAW if Keep both fails and retries the pair in order with a fresh choice', async () => {
  const { client, queue, target } = await setupQueue();
  const { ApiError } = await import('@/api/_client');
  const collision = new ApiError(409, '{"statusCode":409,"message":"api.photosUploadCollision"}');
  const upload = client.photo.uploadFile;
  upload.mockRejectedValueOnce(collision).mockRejectedValueOnce(new Error('offline'));
  const files = [{ name: 'C.RAF' }, { name: 'C.JPG' }];
  await act(async () => queue().startUploads(files, { ...target, kind: 'gallery' }));
  await act(async () => queue().resolveCollision(queue().collision.id, 'rename', true));
  expect(upload).toHaveBeenCalledTimes(2);
  expect(queue().items.map((item) => item.status)).toEqual(['failed', 'canceled']);
  upload.mockRejectedValueOnce(collision).mockResolvedValueOnce({ id: 'c', name: 'C (1).JPG' });
  await act(async () => queue().retryItem(queue().items[1].id));
  expect(queue().collision.name).toBe('C.JPG');
  await act(async () => queue().resolveCollision(queue().collision.id, 'rename'));
  expect(upload.mock.lastCall[2]).toBe('C (1).RAF');
  expect(queue().items.map((item) => item.status)).toEqual(['uploaded', 'uploaded']);
});

it('only reuses Replace where available and forgets the choice before a later retry', async () => {
  const { client, createFile, queue, target } = await setupQueue();
  client.files.checkUpload = async ({ name }) => ({ collision: true, canReplace: name !== 'folder' });
  createFile.mockRejectedValueOnce(new Error('offline'));
  const files = ['a', 'b', 'folder', 'c'].map((name) => ({ name }));
  await act(async () => queue().startUploads(files, target));
  await act(async () => queue().resolveCollision(queue().collision.id, 'replace', true));
  expect(queue().collision.name).toBe('folder');
  expect(createFile.mock.calls.map(([dto]) => dto.conflict)).toEqual(['replace', 'replace']);
  await act(async () => queue().resolveCollision(queue().collision.id, 'skip', true));
  expect(queue().items.map((item) => item.status)).toEqual(['failed', 'uploaded', 'skipped', 'skipped']);
  await act(async () => queue().retryItem(queue().items[0].id));
  expect(queue().collision.name).toBe('a');
  await act(async () => queue().cancelRemaining());
});

it('asks again if a replacement collides twice and does not apply All to unrelated errors', async () => {
  const { client, createFile, queue, target } = await setupQueue();
  const { ApiError } = await import('@/api/_client');
  client.files.checkUpload = async () => ({ collision: true, canReplace: true });
  createFile
    .mockRejectedValueOnce(new ApiError(409, '{"statusCode":409,"message":"api.filesUploadCollision"}'))
    .mockRejectedValueOnce(new ApiError(409, '{"statusCode":409,"message":"api.commonConflict"}'));
  await act(async () => queue().startUploads([{ name: 'a' }, { name: 'b' }], target));
  await act(async () => queue().resolveCollision(queue().collision.id, 'replace', true));
  expect(queue().collision.name).toBe('a');
  await act(async () => queue().resolveCollision(queue().collision.id, 'skip'));
  expect(queue().items.map((item) => item.status)).toEqual(['skipped', 'failed']);
  expect(createFile).toHaveBeenCalledTimes(2);
});

it('places successful uploads together, deduplicates photos and places only new successes on retry', async () => {
  const { client, queryClient, queue, target, upload } = await setupQueue();
  const files = ['first', 'second', 'third', 'third'].map((name) => ({ name }));
  client.photo.uploadFile.mockRejectedValueOnce(new Error('offline'));
  await act(async () => queue().startUploads(files, { ...target, kind: 'gallery', albumId: 'album' }));
  expect(client.album.addPhotos).toHaveBeenCalledExactlyOnceWith('album', { photoIds: ['second', 'third'] });
  for (const resource of ['gallery', 'album-search', 'albums']) {
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: [resource, target.serverId] });
  }
  expect(upload).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ uploaded: 3, failed: 1, albumWarning: false })
  );
  client.album.addPhotos.mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => queue().retryItem(queue().items[0].id));
  expect(client.album.addPhotos).toHaveBeenCalledTimes(2);
  expect(client.album.addPhotos).toHaveBeenLastCalledWith('album', { photoIds: ['first'] });
  expect(queue().items.map((item) => Boolean(item.warning))).toEqual([true, false, false, false]);
  expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({ uploaded: 4, failed: 0, albumWarning: true }));
});

it('places completed chunks before the rest of a long upload finishes', async () => {
  const { client, queue, target, upload } = await setupQueue();
  const last = Promise.withResolvers();
  const files = Array.from({ length: 101 }, (_, i) => ({ name: String(i) }));
  client.photo.uploadFile.mockImplementation(async (_shelfId, file) =>
    file.name === '100' ? last.promise : { id: file.name }
  );
  await act(async () => queue().startUploads(files, { ...target, kind: 'gallery', albumId: 'album' }));
  expect(client.album.addPhotos).toHaveBeenCalledExactlyOnceWith('album', {
    photoIds: files.slice(0, 100).map((file) => file.name),
  });
  expect(upload).not.toHaveBeenCalled();
  await act(async () => last.resolve({ id: '100' }));
  expect(client.album.addPhotos).toHaveBeenCalledTimes(2);
  expect(client.album.addPhotos).toHaveBeenLastCalledWith('album', { photoIds: ['100'] });
  expect(upload).toHaveBeenCalledOnce();
});

it('places already uploaded photos after cancellation and waits for placement before reporting the batch', async () => {
  const { client, queue, target, upload } = await setupQueue();
  const placement = Promise.withResolvers();
  client.album.addPhotos.mockImplementationOnce(() => placement.promise);
  client.photo.uploadFile.mockImplementation(async (_shelfId, file, _name, { signal }) => {
    if (file.name === 'last' || file.name === 'skipped') {
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }
    return { id: file.name };
  });
  const files = ['first', 'second', 'last', 'skipped'].map((name) => ({ name }));
  await act(async () => queue().startUploads(files, { ...target, kind: 'gallery', albumId: 'album' }));
  expect(client.album.addPhotos).not.toHaveBeenCalled();
  await act(async () => queue().cancelRemaining());
  expect(upload).not.toHaveBeenCalled();
  expect(client.album.addPhotos).toHaveBeenCalledExactlyOnceWith('album', { photoIds: ['first', 'second'] });
  await act(async () => placement.resolve({ id: 'album', shelfId: 'private', photoIds: ['first'] }));
  expect(queue().items.map((item) => Boolean(item.warning))).toEqual([false, true, false, false]);
  expect(upload).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ uploaded: 2, canceled: 2, albumWarning: true })
  );
});

it('never sends pending photo IDs to a replacement account', async () => {
  const { client, queue, target, upload } = await setupQueue();
  client.photo.uploadFile.mockImplementationOnce(async () => {
    client.account = { id: 'bob' };
    return { id: 'private' };
  });
  await act(async () => queue().startUploads([{ name: 'first' }], { ...target, kind: 'gallery', albumId: 'album' }));
  expect(client.album.addPhotos).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  expect(queue().items[0]).toMatchObject({ status: 'uploaded', warning: expect.any(String) });
  expect(queue().hasActiveUploads).toBe(false);
});

it('does not send a file under a different account after a filename conflict', async () => {
  const { client, createFile, queue, target, upload } = await setupQueue();
  client.files.checkUpload = async () => ({ collision: true, canReplace: true, suggestedName: 'file (1).txt' });
  await act(async () => queue().startUploads([{ name: 'file.txt' }], target));
  client.account = { id: 'bob' };
  await act(async () => queue().resolveCollision(queue().collision.id, 'replace'));
  expect(createFile).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  expect(queue().items[0].status).toBe('failed');
});

it('logs File upload outcomes per batch, retaining the original account and ID across retries', async () => {
  const { client, createFile, queryClient, queue, recordToast, server, target, toast, upload } = await setupQueue();
  createFile
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce({ file: { name: 'other.txt' }, skipped: true });
  const files = [{ name: 'file.txt' }, { name: 'other.txt' }];
  await act(async () => queue().startUploads(files, target));
  const { id, batchId } = queue().items[0];
  const outcome = {
    batchId,
    source: 'files',
    uploaded: 0,
    duplicates: 0,
    skipped: 1,
    canceled: 0,
    failed: 1,
    albumWarning: false,
  };
  expect(upload).toHaveBeenCalledExactlyOnceWith(outcome);
  expect(recordToast).not.toHaveBeenCalled();
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['notifications', server.id] });
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith('1 uploads.result.failed · 1 uploads.result.skipped', {
    description: 'Home · nav.files',
  });

  client.account = { id: 'bob' };
  await act(async () => queue().retryItem(id));
  expect(upload).toHaveBeenCalledOnce();
  expect(createFile).toHaveBeenCalledTimes(2);
  client.account = { id: 'alice' };
  upload.mockRejectedValueOnce(new Error('offline'));
  await act(async () => queue().retryItem(id));
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload).toHaveBeenLastCalledWith({ ...outcome, uploaded: 1, failed: 0 });
  expect(queue().items[0].status).toBe('uploaded');
  expect(recordToast).toHaveBeenCalledExactlyOnceWith({
    accounts: ['a:alice'],
    tone: 'warning',
    title: '1 uploads.result.uploaded · 1 uploads.result.skipped',
    description: 'Home · nav.files',
  });
});
