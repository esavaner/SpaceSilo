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
  const files = { items: [], resolveCollision: vi.fn() };
  const job = {
    id: 'moving',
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
  vi.doMock('@/providers/DeviceMediaUploadProvider', () => ({ useDeviceMediaUpload: () => ({ manualItems: [] }) }));
  vi.doMock('@/providers/FileUploadProvider', () => ({ useFileUpload: () => files }));
  vi.doMock('@/providers/TransferProvider', () => ({ useTransfers: () => transfers }));
  vi.doMock('react-i18next');
  vi.doMock('styled-components/native');
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('./theme.mjs')),
    useModal: () => ({ closeModal: vi.fn() }),
    Modal: container,
    ModalButtons: container,
    Switch: toggle,
    EmptyState: ({ description }) => text({ children: description }),
    Text: { S: text, Label: text, M: text, Caption: text },
    ProgressBar: progress,
    Button: (props) => {
      buttons.set(props.children, props);
      return null;
    },
  }));
  vi.doMock('../src/components/SummaryCard', () => ({ SummaryCard: empty }));
  const { UploadDetailsModal } = await import('../src/components/modals/UploadDetails.modal');
  const render = async () => {
    buttons.clear();
    labels.length = 0;
    await act(async () => root.render(createElement(UploadDetailsModal)));
  };
  return { buttons, files, job, labels, progress, render, toggle, transfers };
}

it('starts All off for each upload prompt and only applies it when an action is chosen', async () => {
  const { buttons, files, render, toggle } = await setupQueue();
  files.collision = { id: 'a', batchId: 'batch', name: 'a.jpg', kind: 'gallery', canReplace: false };
  await render();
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
  expect(progress.mock.lastCall[0]).toMatchObject({ value: 36, label: 'transfers.itemProgress' });
  buttons.get('cancel').onPress();
  expect(transfers.cancel).toHaveBeenCalledWith(job.id);
  transfers.collision = { id: 't', name: job.name, kind: 'transfer', source: 'A', destination: 'B', canReplace: false };
  await render();
  expect([...buttons.keys()]).toEqual(['keepBoth', 'skip', 'transfers.cancelRemaining']);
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
  buttons.get('transfers.retryCleanup').onPress();
  expect(transfers.retry).toHaveBeenCalledWith(job.id);
});

it('keeps ongoing uploads visible in a long queue and updates the page as items clear', async () => {
  const { buttons, files, labels, render, transfers } = await setupQueue();
  transfers.jobs = [];
  files.items = Array.from({ length: 20 }, (_, id) => ({ id, name: `done-${id}`, status: 'uploaded', progress: 100 }));
  files.items.push({ id: 20, name: 'active', status: 'uploading', progress: 10 });
  files.hasActiveUploads = true;
  await render();
  expect(labels).toContain('active');
  expect(labels).not.toContain('done-19');
  labels.length = 0;
  await act(async () => buttons.get('uploads.next').onPress());
  expect(labels).toContain('done-19');
  expect(labels).not.toContain('active');

  files.items = files.items.slice(-1);
  await render();
  expect(labels).toContain('active');
  expect(buttons.has('uploads.next')).toBe(false);
  files.items = [];
  files.hasActiveUploads = false;
  await render();
  expect(labels).toContain('uploads.empty');
});
