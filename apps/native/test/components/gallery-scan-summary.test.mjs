import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { en } from '../fixtures/i18n';
import { createTestRoot, trackComponent, trackControls, trackText } from '../fixtures/react-root.mjs';

const { Text, labels } = trackText();
const buttons = trackControls();
const Path = trackComponent();
const Modal = trackComponent(({ children }) => children);
let gallery, root;
beforeEach(() => {
  root = createTestRoot();
});

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => (queryKey[0] === 'server-gallery-stats' ? { data: gallery, isError: !gallery } : {}),
}));
vi.mock('react-native-svg', () => ({ default: ({ children }) => children, Circle: () => null, Path }));
vi.mock('react-i18next', () => import('../fixtures/i18n'));
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => ({
  ...(await import('../fixtures/theme.mjs')),
  ErrorMessage: Text,
  Text: { H2: Text, H3: Text, L: Text, M: Text, S: Text, Caption: Text },
  LoadingState: () => null,
  useModal: () => ({ openModal: root.render }),
  Modal,
  ModalButtons: ({ children }) => children,
  Button: buttons.Control,
  IconButton: buttons.Control,
}));

const { SummaryCard } = await import('@/components/SummaryCard');
const { ServerStorage } = await import('@/components/server-storage');
const { GalleryScanSummary } = await import('@/components/gallery/GalleryScanSummary');

const usage = (bytes, count = 1) => ({ bytes, count });
const shelf = (files, trash = usage(0, 0)) => [{ shelfId: 'home', files, trash }];
async function storage(stats, files) {
  gallery = stats;
  await root.render(createElement(ServerStorage, { server: { id: 'home', client: {} }, focused: true, files }));
  return labels();
}

it('omits incomplete shelf measurements and unmeasured backups from storage totals', async () => {
  const text = await storage({ shelves: shelf(usage(1024)) }, { shelves: [], backups: { status: 'unmeasured' } });
  expect(text).toEqual(expect.arrayContaining(['Originals', '1.0 KB', en.connections.storageExcluded]));
  expect(text).not.toContain('FILES_PATH');
  expect(text).not.toContain('Backups');
});

it('sorts measured storage by size and groups the details by path', async () => {
  const text = await storage(
    { shelves: shelf(usage(4096, 2), usage(512)), derivatives: { thumbnails: usage(64), previews: usage(64) } },
    { shelves: shelf(usage(1024), usage(384)), backups: { status: 'ready', usage: usage(2048, 2) } }
  );
  expect(Path.all()).toHaveLength(7);
  const section = (start, end) => text.slice(text.indexOf(start), end && text.indexOf(end));
  expect(section('8.0 KB', 'Storage by path').join(' ')).toBe(
    '8.0 KB Originals 50% Backups 25% Files 12.5% Gallery trash 6.3% File trash 4.7% Thumbnails 0.8% Previews 0.8%'
  );
  expect(section('STORAGE_PATH', 'FILES_PATH')).toEqual(
    expect.arrayContaining(['Originals', '4.0 KB', 'Avg. 2.0 KB', 'Gallery trash', '512.0 B', 'Backups', '2.0 KB'])
  );
  expect(section('FILES_PATH', 'APPDATA_PATH')).toEqual(
    expect.arrayContaining(['Files', '1.0 KB', 'Avg. 1.0 KB', 'File trash', '384.0 B'])
  );
  expect(section('APPDATA_PATH')).toEqual(expect.arrayContaining(['Thumbnails', '64.0 B', 'Avg. 64.0 B', 'Previews']));
});

it('keeps the zero-byte Gallery chart visible during the first storage scan', async () => {
  const text = await storage({ shelves: [] }, { measuring: true, backups: { status: 'calculating' } });
  expect(text.slice(0, text.indexOf('Storage by path'))).toContain('0 B');
  expect(Path.all()).toEqual([]);
  expect(text).toContain('Avg. —');
  expect(text.join(' ')).not.toMatch(/Thumbnails|APPDATA_PATH|FILES_PATH/);
});

const measured = { shelves: shelf(usage(1024)) };
it.each([
  ['Files', 'Originals', en.connections.galleryStatsFailed, null, measured],
  ['Originals', 'Files', en.connections.fileStatsFailed, measured, { failed: true }],
])('keeps %s storage visible when %s fails', async (visible, missing, message, stats, files) => {
  const text = await storage(stats, files);
  expect(text).toEqual(expect.arrayContaining([message, visible, '1.0 KB']));
  expect(text).not.toContain(missing);
});

async function openDetails(title) {
  const name = title + ' · Details';
  expect(buttons.get(name)['aria-haspopup']).toBe('dialog');
  await buttons.press(name);
  expect(Modal.current().title).toBe(title);
  expect(buttons.has('Close')).toBe(true);
  return labels();
}

it('prioritizes scan issues and shows the operation, failed paths and reasons in Details', async () => {
  const scan = {
    status: 'completed',
    mode: 'index-and-organize',
    imageFiles: 96,
    sidecarFiles: 4,
    processedFiles: 100,
    indexedFiles: 10,
    movedItems: 7,
    failedItems: 1,
    failures: [{ path: 'album/file.jpg', messageKey: 'api.galleryScanOrganizeFailed' }],
    unknownRoots: ['unknown-folder'],
    reservedRoots: [],
  };
  await root.render(createElement(GalleryScanSummary, { scan }));
  const title = 'Scan finished with issues';
  expect(labels()).toEqual([
    title,
    '1',
    'Files with errors',
    '1',
    'Unrecognized locations',
    '10',
    'Files added to Gallery',
  ]);
  const details = await openDetails(title);
  expect(details).toEqual(
    expect.arrayContaining([
      'Find and organize new files',
      'Files added to Gallery',
      'Files checked',
      'Items organized',
      'Related files',
      'Photo and video files',
      'album/file.jpg',
      "Gallery couldn't organize this item.",
      expect.stringContaining('unknown-folder'),
    ])
  );
});

it('reveals overflow metrics in Details and displays them directly inside an existing dialog', async () => {
  const metrics = [
    ['Uploaded', 7000],
    ['Failed', 3],
    ['Skipped', 2],
    ['Canceled', 1],
  ];
  const summary = (inModal) => root.render(createElement(SummaryCard, { title: 'Uploads', metrics, inModal }));
  await summary(false);
  expect(labels()).not.toContain('Canceled');
  expect(await openDetails('Uploads')).toEqual(['Uploaded', '7,000', 'Failed', '3', 'Skipped', '2', 'Canceled', '1']);
  await summary(true);
  expect(labels()).toContain('Canceled');
  expect(buttons.labels()).toEqual([]);
});

it('reports a stopped scan without implying that the library is up to date', async () => {
  const scan = {
    status: 'failed',
    errorKey: 'api.galleryScanFailed',
    failures: [],
    unknownRoots: [],
    reservedRoots: [],
  };
  await root.render(createElement(GalleryScanSummary, { scan }));
  expect(labels()).toEqual(['Scan failed', "The Gallery scan couldn't finish."]);
});
