import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { useUploadCollision } from '../src/hooks/useUploadCollision';
import { createTestRoot } from './react-root.mjs';

it('ignores stale collision answers and cancels pending prompts on unmount', async () => {
  const root = createTestRoot();
  let queue;
  function Probe() {
    queue = useUploadCollision();
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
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
  await act(async () => root.render(null));
  await expect(answer).resolves.toBe('cancel');
});

async function setupQueue() {
  vi.resetModules();
  const root = createTestRoot();
  const buttons = new Map();
  const container = ({ children }) => children;
  const empty = () => null;
  const labels = [];
  const text = ({ children }) => {
    labels.push(children);
    return null;
  };
  const progress = vi.fn(empty);
  const toggle = vi.fn(empty);
  const modal = vi.fn(({ pinnedHeader, children }) => createElement(container, null, pinnedHeader, children));
  const footer = vi.fn(container);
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
  const button = (props) => {
    buttons.set(props.accessibilityLabel ?? props.children.props?.children ?? props.children, props);
    return null;
  };
  vi.doMock('../../shared/src/config/theme', () => import('./theme.mjs'));
  vi.doMock('../../shared/src/assets/icons', () => import('./theme.mjs'));
  vi.doMock('../../shared/src/components/button', () => ({ Button: button }));
  vi.doMock('../../shared/src/components/input', () => ({ Input: empty }));
  vi.doMock('../../shared/src/components/text', () => ({ Text: { M: text, Button: text } }));
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('./theme.mjs')),
    ...(await import('../../shared/src/components/pagination')),
    useModal: () => ({ closeModal: vi.fn() }),
    Modal: modal,
    ModalButtons: footer,
    Switch: toggle,
    EmptyState: ({ description }) => text({ children: description }),
    Text: { S: text, Label: text, M: text, Caption: text },
    ProgressBar: progress,
    Button: button,
  }));
  vi.doMock('../src/components/SummaryCard', () => ({ SummaryCard: empty }));
  const { UploadDetailsModal } = await import('../src/components/modals/UploadDetails.modal');
  const render = async () => {
    buttons.clear();
    labels.length = 0;
    await act(async () => root.render(createElement(UploadDetailsModal)));
  };
  return { buttons, device, files, footer, job, labels, modal, progress, render, toggle, transfers };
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
  expect(progress.mock.calls.map(([props]) => props)).toEqual([
    expect.objectContaining({ label: 'uploads.files', value: 69 }),
    expect.objectContaining({ label: 'uploads.itemProgress uploading.jpg', value: 45 }),
  ]);
  expect(buttons.get('uploads.retry failed.jpg').disabled).toBe(true);
  buttons.get('uploads.cancel queued.jpg').onPress();
  expect(files.cancelItem).toHaveBeenCalledWith('queued');
  buttons.get('uploads.cancel uploading.jpg').onPress();
  expect(files.cancelItem).toHaveBeenCalledWith('uploading');
  expect(buttons.has('uploads.cancel uploaded.jpg')).toBe(false);
  files.items = files.items.slice(2);
  files.hasActiveUploads = false;
  progress.mockClear();
  await render();
  expect(progress).not.toHaveBeenCalled();
  expect(buttons.get('uploads.retry failed.jpg').disabled).toBe(false);
  buttons.get('uploads.retry failed.jpg').onPress();
  expect(files.retryItem).toHaveBeenCalledWith('failed');
});

it('identifies previously uploaded phone photos in the queue as in the result summary', async () => {
  const { device, labels, render, transfers } = await setupQueue();
  transfers.jobs = [];
  device.manualItems = [
    { id: 'one', name: 'one.jpg', deviceItem: {}, result: 'deduplicated', status: 'uploaded', progress: 100 },
  ];
  await render();
  expect(labels).toContain('uploads.status.duplicates');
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
  expect(labels).toEqual(expect.arrayContaining(['a.jpg', 'a (1).jpg', 'collision.rawPair a.RAF']));
  expect(toggle.mock.lastCall[0]).toMatchObject({ label: 'collision.all', checked: false });
  expect(buttons.get('replace').disabled).toBe(true);
  await act(async () => toggle.mock.lastCall[0].onValueChange(true));
  expect(files.resolveCollision).not.toHaveBeenCalled();
  buttons.get('keepBoth').onPress();
  expect(files.resolveCollision).toHaveBeenCalledWith('a', 'rename', true);
  files.collision = { id: 'b', batchId: 'another', name: 'b.jpg', kind: 'file', canReplace: true };
  await render();
  expect(toggle.mock.lastCall[0].checked).toBe(false);
  await act(async () => toggle.mock.lastCall[0].onValueChange(true));
  await act(async () => toggle.mock.lastCall[0].onValueChange(false));
  buttons.get('skip').onPress();
  expect(files.resolveCollision).toHaveBeenCalledWith('b', 'skip', false);
});

it('shows transfer controls in the upload queue and keeps simultaneous collision choices separate', async () => {
  const { buttons, files, job, labels, progress, render, toggle, transfers } = await setupQueue();
  await render();
  expect(progress.mock.lastCall[0]).toMatchObject({ value: 36, label: 'transfers.itemProgress file.txt' });
  buttons.get('transfers.cancel file.txt').onPress();
  expect(transfers.cancel).toHaveBeenCalledWith(job.id);
  transfers.collision = { id: 't', name: job.name, kind: 'transfer', source: 'A', destination: 'B', canReplace: false };
  await render();
  expect([...buttons.keys()]).toEqual(['transfers.cancelRemaining', 'skip', 'keepBoth']);
  expect(toggle).not.toHaveBeenCalled();
  files.collision = { id: 'f', name: job.name, kind: 'file', canReplace: true };
  await render();
  buttons.get('keepBoth').onPress();
  expect(transfers.resolveCollision).toHaveBeenCalledWith('t', 'rename', false);
  transfers.collision = null;
  await render();
  expect(buttons.get('replace').disabled).toBe(false);
  buttons.get('replace').onPress();
  expect(files.resolveCollision).toHaveBeenCalledWith('f', 'replace', false);
  files.collision = null;
  Object.assign(job, { status: 'failed', filePath: 'new/file (1).txt', progress: 100 });
  await render();
  expect(labels).toContain('transfers.cleanupPending');
  expect(labels).toContain('Server A /file.txt → Server B /new/file (1).txt');
  const cleanup = buttons.get('transfers.retryCleanupNamed file.txt');
  expect(cleanup.children).toBe('transfers.retryCleanup');
  cleanup.onPress();
  expect(transfers.retry).toHaveBeenCalledWith(job.id);
});

it('pins progress and the shared pager while the queue changes pages and shrinks', async () => {
  const { buttons, files, footer, labels, modal, render, transfers } = await setupQueue();
  transfers.jobs = [];
  files.items = Array.from({ length: 20 }, (_, id) => ({ id, name: `done-${id}`, status: 'uploaded', progress: 100 }));
  files.items.push({ id: 20, name: 'active', target: { kind: 'file' }, status: 'uploading', progress: 10 });
  files.hasActiveUploads = true;
  await render();
  expect(modal.mock.lastCall[0].pinnedHeader).toBeTruthy();
  expect(modal.mock.lastCall[0].page).toBe(0);
  const { Pagination } = await import('../../shared/src/components/pagination');
  expect(footer.mock.lastCall[0].children[0].type).toBe(Pagination);
  expect(labels).toContain('active');
  expect(labels).not.toContain('done-19');
  expect(buttons.get('pagination.previous').disabled).toBe(true);
  labels.length = 0;
  await act(async () => buttons.get('pagination.next').onPress());
  expect(modal.mock.lastCall[0].page).toBe(1);
  expect(buttons.get('pagination.next').disabled).toBe(true);
  expect(labels).toContain('done-19');
  expect(labels).not.toContain('active');

  files.items = files.items.slice(-1);
  await render();
  expect(labels).toContain('active');
  expect(modal.mock.lastCall[0].page).toBeUndefined();
  expect(buttons.has('pagination.next')).toBe(false);
  files.items = [];
  files.hasActiveUploads = false;
  await render();
  expect(labels).toContain('uploads.empty');
});

it('pages files, transfers and phone uploads together without mixing their actions', async () => {
  const { buttons, device, files, labels, render, transfers } = await setupQueue();
  files.items = Array.from({ length: 19 }, (_, id) => ({ id, name: `file-${id}`, status: 'uploaded', progress: 100 }));
  device.manualItems = [{ id: 'moving', deviceItem: {}, name: 'phone.jpg', status: 'uploading', progress: 40 }];
  device.hasActiveUploads = true;
  await render();
  expect(labels).toContain('file-17');
  expect(labels).not.toContain('file-18');
  buttons.get('uploads.cancel phone.jpg').onPress();
  expect(device.cancelItem).toHaveBeenCalledWith('moving');
  expect(transfers.cancel).not.toHaveBeenCalled();
  buttons.get('transfers.cancel file.txt').onPress();
  expect(transfers.cancel).toHaveBeenCalledWith('moving');
  labels.length = 0;
  await act(async () => buttons.get('pagination.next').onPress());
  expect(labels).toContain('file-18');
  expect(labels).not.toContain('file.txt');
  expect(labels).not.toContain('phone.jpg');
});
