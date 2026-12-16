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

it('shows transfer controls in the upload queue and keeps simultaneous collision choices separate', async () => {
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
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('styled-components/native', () => ({ default: { View: () => container } }));
  vi.doMock('@repo/shared/native', () => ({
    theme: { spacing: {}, radius: {}, borderWeight: {}, colors: { surface: {}, neutral: {}, text: {} } },
    useThemeColors: () => ({ success: {}, error: {}, text: {} }),
    useModal: () => ({ closeModal: vi.fn() }),
    Icon: new Proxy({}, { get: () => empty }),
    Modal: container,
    ModalTitle: empty,
    ModalButtons: container,
    Text: { S: text, Label: text, M: text, Caption: text },
    ProgressBar: progress,
    Button: (props) => {
      buttons.set(props.children, props);
      return null;
    },
  }));
  vi.doMock('../src/components/layout', () => ({ CompactStack: container, ItemDetails: container, Row: container }));
  vi.doMock('../src/components/SummaryCard', () => ({ SummaryCard: empty }));
  for (const name of [
    'components/UploadQueue',
    'utils/upload-summary',
    'i18n/translate',
    'utils/common',
    'utils/device-media-sync-text',
  ])
    vi.doMock('@/' + name, () => vi.importActual('../src/' + name));
  const { UploadDetailsModal } = await import('../src/components/modals/UploadDetails.modal');
  const render = async () => {
    buttons.clear();
    labels.length = 0;
    await act(async () => root.render(createElement(UploadDetailsModal)));
  };
  await render();
  expect(progress.mock.lastCall[0]).toMatchObject({ value: 36, label: 'transfers.itemProgress' });
  buttons.get('cancel').onPress();
  expect(transfers.cancel).toHaveBeenCalledWith(job.id);
  transfers.collision = { id: 't', name: job.name, kind: 'transfer', source: 'A', destination: 'B', canReplace: false };
  await render();
  expect([...buttons.keys()]).toEqual(['keepBoth', 'skip', 'transfers.cancelRemaining']);
  files.collision = { id: 'f', name: job.name, kind: 'file', canReplace: true };
  await render();
  buttons.get('keepBoth').onPress();
  expect(transfers.resolveCollision).toHaveBeenCalledWith('t', 'rename');
  transfers.collision = null;
  await render();
  expect(buttons.get('replace').disabled).toBe(false);
  buttons.get('replace').onPress();
  expect(files.resolveCollision).toHaveBeenCalledWith('f', 'replace');
  files.collision = null;
  Object.assign(job, { status: 'failed', filePath: 'new/file (1).txt', progress: 100 });
  await render();
  expect(labels).toContain('transfers.cleanupPending');
  expect(labels).toContain('Server A /file.txt → Server B /new/file (1).txt');
  buttons.get('transfers.retryCleanup').onPress();
  expect(transfers.retry).toHaveBeenCalledWith(job.id);
});
