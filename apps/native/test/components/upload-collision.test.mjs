import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { useUploadCollision } from '@/hooks/useUploadCollision';
import { createTestRoot, trackComponent, trackControls, trackText } from '../fixtures/react-root.mjs';

it('ignores stale collision answers and cancels pending prompts on unmount', async () => {
  const root = createTestRoot();
  let queue;
  await root.renderHook(() => {
    queue = useUploadCollision();
  })();
  let answer;
  await act(async () => {
    answer = queue.requestCollision({ id: 'a' });
    queue.resolveCollision('a', 'skip');
  });
  await expect(answer).resolves.toBe('skip');
  await act(async () => {
    answer = queue.requestCollision({ id: 'b' });
    queue.resolveCollision('a', 'replace');
  });
  expect(queue.collision.id).toBe('b');
  await root.render(null);
  await expect(answer).resolves.toBe('cancel');
});

async function setupQueue() {
  vi.resetModules();
  const root = createTestRoot();
  const buttons = trackControls();
  const container = ({ children }) => children;
  const empty = () => null;
  const { Text: text, labels } = trackText();
  const ProgressBar = trackComponent();
  const progress = () => Object.fromEntries(ProgressBar.all().map(({ label, value }) => [label, value]));
  const toggle = trackComponent();
  const modal = trackComponent(({ pinnedHeader, children }) => createElement(container, null, pinnedHeader, children));
  const files = { items: [], resolveCollision: vi.fn(), cancelItem: vi.fn(), retryItem: vi.fn() };
  const device = { manualItems: [], cancelItem: vi.fn() };
  const job = {
    id: 'moving',
    kind: 'files',
    name: 'file.txt',
    action: 'move',
    run: vi.fn(),
    progress: 36,
    status: 'relaying',
    source: { label: 'Server A' },
    uri: 'file.txt',
    destination: { label: 'Server B' },
    path: 'new',
  };
  const transfers = { jobs: [job], cancel: vi.fn(), retry: vi.fn(), resolveCollision: vi.fn() };
  vi.doMock('@/providers/DeviceMediaUploadProvider', () => ({ useDeviceMediaUpload: () => device }));
  vi.doMock('@/providers/FileUploadProvider', () => ({ useFileUpload: () => files }));
  vi.doMock('@/providers/TransferProvider', () => ({ useTransfers: () => transfers }));
  vi.doMock('react-i18next', () => ({
    useTranslation: () => ({ t: (key, values) => (values?.name ? key + ' ' + values.name : key) }),
  }));
  vi.doMock('styled-components/native');
  vi.doMock('../../../shared/src/config/theme', () => import('../fixtures/theme.mjs'));
  vi.doMock('../../../shared/src/assets/icons', () => import('../fixtures/theme.mjs'));
  vi.doMock('../../../shared/src/components/button', () => ({ Button: buttons.Control }));
  vi.doMock('../../../shared/src/components/input', () => ({ Input: empty }));
  vi.doMock('../../../shared/src/components/text', () => ({ Text: { M: text, Button: text } }));
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../fixtures/theme.mjs')),
    ...(await import('../../../shared/src/components/pagination')),
    useModal: () => ({ closeModal: vi.fn() }),
    Modal: modal,
    ModalButtons: container,
    Switch: toggle,
    EmptyState: ({ description }) => createElement(text, null, description),
    Text: { S: text, Label: text, M: text, Caption: text },
    ProgressBar,
    IconButton: buttons.Control,
    Button: buttons.Control,
  }));
  vi.doMock('@/components/SummaryCard', () => ({ SummaryCard: empty }));
  const { UploadDetailsModal } = await import('@/components/modals/UploadDetails.modal');
  const render = () => root.render(createElement(UploadDetailsModal));
  return { buttons, device, files, job, labels, modal, progress, render, toggle, transfers };
}

it('shows per-file progress only for moving data and keeps the right action on each row', async () => {
  const { buttons, files, progress, render, transfers } = await setupQueue();
  transfers.jobs = [];
  files.items = ['queued', 'uploading', 'failed', 'uploaded', 'skipped'].map((status) => ({
    id: status,
    name: status + '.jpg',
    target: { kind: 'gallery' },
    status,
    progress: status === 'uploading' ? 45 : 0,
  }));
  files.hasActiveUploads = true;
  await render();
  expect(progress()).toEqual({ 'uploads.files': 69, 'uploads.itemProgress uploading.jpg': 45 });
  expect(buttons.get('uploads.retry failed.jpg').disabled).toBe(true);
  await buttons.press('uploads.cancel queued.jpg');
  expect(files.cancelItem).toHaveBeenCalledWith('queued');
  await buttons.press('uploads.cancel uploading.jpg');
  expect(files.cancelItem).toHaveBeenCalledWith('uploading');
  expect(buttons.has('uploads.cancel uploaded.jpg')).toBe(false);
  files.items = files.items.slice(2);
  files.hasActiveUploads = false;
  await render();
  expect(progress()).toEqual({});
  expect(buttons.get('uploads.retry failed.jpg').disabled).toBe(false);
  await buttons.press('uploads.retry failed.jpg');
  expect(files.retryItem).toHaveBeenCalledWith('failed');
});

it('identifies previously uploaded phone photos in the queue as in the result summary', async () => {
  const { device, labels, render, transfers } = await setupQueue();
  transfers.jobs = [];
  device.manualItems = [
    { id: 'one', name: 'one.jpg', deviceItem: {}, result: 'deduplicated', status: 'uploaded', progress: 100 },
  ];
  await render();
  expect(labels()).toContain('uploads.status.duplicates');
});

it('shows both names and starts the batch switch off for each upload prompt', async () => {
  const { buttons, files, labels, render, toggle } = await setupQueue();
  files.collision = {
    id: 'a',
    batchId: 'batch',
    name: 'a.jpg',
    suggestedName: 'a (1).jpg',
    rawName: 'a.RAF',
    kind: 'gallery',
    canReplace: false,
  };
  await render();
  expect(labels()).toEqual(expect.arrayContaining(['a.jpg', 'a (1).jpg', 'collision.rawPair a.RAF']));
  expect(toggle.current()).toMatchObject({ label: 'collision.all', checked: false });
  expect(buttons.get('replace').disabled).toBe(true);
  await act(async () => toggle.current().onValueChange(true));
  expect(files.resolveCollision).not.toHaveBeenCalled();
  await buttons.press('keepBoth');
  expect(files.resolveCollision).toHaveBeenCalledWith('a', 'rename', true);
  files.collision = { id: 'b', batchId: 'another', name: 'b.jpg', kind: 'file', canReplace: true };
  await render();
  expect(toggle.current().checked).toBe(false);
  await act(async () => toggle.current().onValueChange(true));
  await act(async () => toggle.current().onValueChange(false));
  await buttons.press('skip');
  expect(files.resolveCollision).toHaveBeenCalledWith('b', 'skip', false);
});

it('shows transfer controls in the upload queue and keeps simultaneous collision choices separate', async () => {
  const { buttons, files, job, labels, progress, render, toggle, transfers } = await setupQueue();
  await render();
  expect(progress()['transfers.itemProgress file.txt']).toBe(36);
  await buttons.press('transfers.cancel file.txt');
  expect(transfers.cancel).toHaveBeenCalledWith(job.id);
  transfers.collision = { id: 't', name: job.name, kind: 'transfer', source: 'A', destination: 'B', canReplace: false };
  await render();
  expect(new Set(buttons.labels())).toEqual(new Set(['transfers.cancelRemaining', 'skip', 'keepBoth']));
  expect(toggle.current()).toBeUndefined();
  files.collision = { id: 'f', name: job.name, kind: 'file', canReplace: true };
  await render();
  await buttons.press('keepBoth');
  expect(transfers.resolveCollision).toHaveBeenCalledWith('t', 'rename', false);
  transfers.collision = null;
  await render();
  expect(buttons.get('replace').disabled).toBe(false);
  await buttons.press('replace');
  expect(files.resolveCollision).toHaveBeenCalledWith('f', 'replace', false);
  files.collision = null;
  Object.assign(job, { status: 'failed', filePath: 'new/file (1).txt', progress: 100 });
  await render();
  expect(labels()).toContain('transfers.cleanupPending');
  expect(labels()).toContain('Server A /file.txt → Server B /new/file (1).txt');
  const cleanup = 'transfers.retryCleanupNamed file.txt';
  expect(buttons.get(cleanup).children).toBe('transfers.retryCleanup');
  await buttons.press(cleanup);
  expect(transfers.retry).toHaveBeenCalledWith(job.id);
});

it('keeps progress visible across pages and removes the pager when the queue shrinks', async () => {
  const { buttons, files, labels, modal, progress, render, transfers } = await setupQueue();
  transfers.jobs = [];
  files.items = Array.from({ length: 20 }, (_, id) => ({ id, name: `done-${id}`, status: 'uploaded', progress: 100 }));
  files.items.push({ id: 20, name: 'active', target: { kind: 'file' }, status: 'uploading', progress: 10 });
  files.hasActiveUploads = true;
  await render();
  expect(modal.current().pinnedHeader).toBeTruthy();
  expect(modal.current().page).toBe(0);
  const overall = progress()['uploads.files'];
  expect(overall).toBeDefined();
  expect(progress()['uploads.itemProgress active']).toBe(10);
  expect(labels()).toContain('active');
  expect(labels()).not.toContain('done-19');
  expect(buttons.get('pagination.previous').disabled).toBe(true);
  expect(buttons.get('pagination.next').disabled).toBeFalsy();
  await buttons.press('pagination.next');
  expect(modal.current().page).toBe(1);
  expect(progress()['uploads.files']).toBe(overall);
  expect(progress()['uploads.itemProgress active']).toBeUndefined();
  expect(buttons.get('pagination.previous').disabled).toBeFalsy();
  expect(buttons.get('pagination.next').disabled).toBe(true);
  expect(labels()).toContain('done-19');
  expect(labels()).not.toContain('active');

  files.items = files.items.slice(-1);
  await render();
  expect(labels()).toContain('active');
  expect(modal.current().page).toBeUndefined();
  expect(buttons.has('pagination.next')).toBe(false);
  expect(buttons.has('pagination.previous')).toBe(false);
  files.items = [];
  files.hasActiveUploads = false;
  await render();
  expect(labels()).toContain('uploads.empty');
});

it('pages files, transfers and phone uploads together without mixing their actions', async () => {
  const { buttons, device, files, labels, render, transfers } = await setupQueue();
  files.items = Array.from({ length: 19 }, (_, id) => ({ id, name: `file-${id}`, status: 'uploaded', progress: 100 }));
  device.manualItems = [{ id: 'moving', deviceItem: {}, name: 'phone.jpg', status: 'uploading', progress: 40 }];
  device.hasActiveUploads = true;
  await render();
  expect(labels()).toContain('file-17');
  expect(labels()).not.toContain('file-18');
  await buttons.press('uploads.cancel phone.jpg');
  expect(device.cancelItem).toHaveBeenCalledWith('moving');
  expect(transfers.cancel).not.toHaveBeenCalled();
  await buttons.press('transfers.cancel file.txt');
  expect(transfers.cancel).toHaveBeenCalledWith('moving');
  await buttons.press('pagination.next');
  expect(labels()).toContain('file-18');
  expect(labels()).not.toContain('file.txt');
  expect(labels()).not.toContain('phone.jpg');
});
