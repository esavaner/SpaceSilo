import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

async function setupQueue() {
  vi.resetModules();
  const upload = vi.fn(async () => {});
  const createFile = vi.fn(async () => ({ file: { name: 'file.txt' } }));
  const client = {
    account: { id: 'alice' },
    files: { checkUpload: async () => ({ collision: false }), createFile },
    notifications: { upload },
  };
  const server = { id: 'a', label: 'Home', client };
  const queryClient = { invalidateQueries: vi.fn() };
  const toast = { info: vi.fn(), success: vi.fn(), warning: vi.fn() };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [server] }) }));
  vi.doMock('@tanstack/react-query', () => ({ useQueryClient: () => queryClient }));
  const recordToast = vi.fn();
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  const { subscribeToasts } = await import('../src/lib/toast');
  subscribeToasts(recordToast);
  vi.doMock('react-i18next');
  const { FileUploadProvider, useFileUpload } = await import('../src/providers/FileUploadProvider');
  const root = createTestRoot();
  let queue;
  function Read() {
    queue = useFileUpload();
    return null;
  }
  await act(async () => root.render(createElement(FileUploadProvider, null, createElement(Read))));
  const target = { serverId: server.id, groupId: 'private', path: 'private', kind: 'file' };
  return { client, createFile, queryClient, queue: () => queue, recordToast, server, target, toast, upload };
}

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
