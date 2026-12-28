import { act, createElement } from 'react';
import { en, i18n, t } from './i18n';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { SummaryCard } from '../src/components/SummaryCard';
import { ServerStorage } from '../src/components/server-storage';
import { GalleryScanSummary } from '../src/components/gallery/GalleryScanSummary';

const view = { text: [] };
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => ({ data: view[queryKey[0]], isError: view[queryKey[0]] === null }),
}));
vi.mock('react-native-svg', () => ({
  default: ({ children }) => children,
  Circle: () => null,
  Path: ({ fill }) => {
    view.fills.push(fill);
    return null;
  },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n }) }));
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => {
  const Text = ({ children }) => {
    view.text.push([children].flat().join(''));
    return null;
  };
  return {
    Text: { H2: Text, H3: Text, L: Text, M: Text, S: Text, Caption: Text },
    LoadingState: () => null,
    useModal: () => ({
      openModal: (modal) => view.root.render(modal),
      closeModal: () => view.root.render(null),
    }),
    Modal: ({ children, title }) => {
      view.dialog = title;
      return children;
    },
    ModalButtons: ({ children }) => children,
    Button: (props) => {
      view.button = props;
      return null;
    },
    ...(await import('./theme.mjs')),
  };
});

async function renderSummary(element) {
  view.root = createTestRoot();
  view.text = [];
  view.button = view.dialog = undefined;
  await act(async () => view.root.render(element));
}

function renderScan(scan) {
  return renderSummary(
    createElement(GalleryScanSummary, {
      scan: { status: 'completed', failures: [], reservedRoots: [], unknownRoots: [], ...scan },
    })
  );
}

async function openDetails() {
  expect(view.dialog).toBeUndefined();
  expect(view.button['aria-haspopup']).toBe('dialog');
  expect(view.button.accessibilityLabel).toContain('Details');
  view.text = [];
  await act(async () => view.button.onPress());
  expect(view.button.children).toBe('Close');
}

const empty = { count: 0, bytes: 0 };
function renderStorage(shelves, files, { derivatives, backups, notes, failed = false } = {}) {
  view.fills = [];
  view.calculate = vi.fn();
  view['server-gallery-stats'] = shelves && { shelves, derivatives };
  view.notes = notes;
  return renderSummary(
    createElement(ServerStorage, {
      server: { id: 'home', client: {} },
      focused: true,
      files: {
        backups,
        shelves: files?.map((row) => ({ measuredAt: 123456789, ...row })),
        measuring: backups?.status === 'calculating',
        failed,
        calculate: view.calculate,
      },
    })
  );
}

it('shows Gallery and Notes before the manual Files and Backups scan', async () => {
  const shelves = [{ shelfId: 'home', files: { bytes: 1024, count: 1 }, trash: empty }];
  const notes = { active: { bytes: 512, count: 2 }, trash: { bytes: 512, count: 1 } };
  await renderStorage(shelves, null, { notes, backups: { status: 'unmeasured', usage: null } });
  const legend = view.text.slice(0, view.text.indexOf('Storage by path'));
  expect(legend).toEqual(expect.arrayContaining(['2.0 KB', 'Originals', 'Notes', 'Note trash']));
  expect(legend).not.toContain('Files');
  expect(legend).not.toContain('Backups');
  expect(view.calculate).not.toHaveBeenCalled();
});

it('sorts the storage summary by size and groups the details by path', async () => {
  await renderStorage(
    [{ shelfId: 'home', files: { bytes: 4096, count: 2 }, trash: { bytes: 512, count: 1 } }],
    [{ shelfId: 'home', files: { bytes: 1024, count: 1 }, trash: { bytes: 384, count: 1 } }],
    {
      backups: { status: 'ready', usage: { bytes: 2048, count: 2, measuredAt: 123456789 } },
      derivatives: { thumbnails: { bytes: 64, count: 1 }, previews: { bytes: 64, count: 1 } },
    }
  );
  expect(view.fills).toHaveLength(7);
  expect(view.text.slice(view.text.indexOf('8.0 KB'), view.text.indexOf('Storage by path'))).toEqual([
    '8.0 KB',
    'Originals',
    '50%',
    'Backups',
    '25%',
    'Files',
    '12.5%',
    'Gallery trash',
    '6.3%',
    'File trash',
    '4.7%',
    'Thumbnails',
    '0.8%',
    'Previews',
    '0.8%',
  ]);
  const details = view.text.slice(view.text.indexOf('Storage by path') + 1);
  const storage = details.slice(0, details.indexOf('FILES_PATH'));
  const files = details.slice(details.indexOf('FILES_PATH'), details.indexOf('APPDATA_PATH'));
  const appData = details.slice(details.indexOf('APPDATA_PATH'));
  expect(storage.slice(0, 2)).toEqual(['STORAGE_PATH', 'Originals']);
  expect(storage).toEqual(
    expect.arrayContaining(['4.0 KB', 'Avg. 2.0 KB', 'Gallery trash', '512.0 B', 'Backups', '2.0 KB'])
  );
  expect(files.slice(0, 2)).toEqual(['FILES_PATH', 'Files']);
  expect(files).toEqual(expect.arrayContaining(['1.0 KB', 'Avg. 1.0 KB', 'File trash', '384.0 B']));
  expect(appData.slice(0, 2)).toEqual(['APPDATA_PATH', 'Thumbnails']);
  expect(appData).toEqual(expect.arrayContaining(['64.0 B', 'Avg. 64.0 B', 'Previews']));
  await act(async () => view.button.onPress());
  expect(view.calculate).toHaveBeenCalledTimes(1);
});

it('keeps the zero-byte Gallery chart visible during the first storage scan', async () => {
  await renderStorage([], null, { backups: { status: 'calculating', usage: null } });
  expect(view.text.slice(0, view.text.indexOf('Storage by path'))).toContain('0 B');
  expect(view.fills).toEqual([]);
  expect(view.text).toContain('Avg. —');
  expect(view.text).not.toContain('Thumbnails');
  expect(view.text).not.toContain('APPDATA_PATH');
  expect(view.text).not.toContain('FILES_PATH');
});

it('offers a manual calculation instead of counting missing shelves as zero', async () => {
  await renderStorage([{ shelfId: 'home', files: { bytes: 1024, count: 1 }, trash: empty }], []);
  expect(view.text).toContain(en.connections.filesExcluded);
  expect(view.text).not.toContain('FILES_PATH');
  expect(view.button.children).toBe(en.connections.scanStorage);
  expect(view.calculate).not.toHaveBeenCalled();
  await act(async () => view.button.onPress());
  expect(view.calculate).toHaveBeenCalledTimes(1);
});

it('keeps file storage visible when gallery stats fail', async () => {
  await renderStorage(null, [{ shelfId: 'home', files: { bytes: 1024, count: 1 }, trash: empty }]);
  expect(view.text).toContain(en.connections.galleryStatsFailed);
  expect(view.text).toContain('1.0 KB');
  expect(view.text).not.toContain('Originals');
});

it('keeps gallery storage visible when file stats fail', async () => {
  await renderStorage([], null, { failed: true });
  expect(view.text).toContain(en.connections.fileStatsFailed);
  expect(view.text).toContain('Originals');
  expect(view.text).not.toContain('Files');
});

it('uses the combined file count across shelves without a duplicate shelf view', async () => {
  const shelves = [
    { shelfId: 'a', files: { bytes: 1024, count: 1 }, trash: empty },
    { shelfId: 'b', files: { bytes: 9216, count: 3 }, trash: empty },
  ];
  await renderStorage(
    shelves,
    shelves.map(({ shelfId }) => ({ shelfId, files: empty, trash: empty }))
  );
  expect(view.text).toContain('Avg. 2.5 KB');
  expect(view.text).not.toContain('Avg. 1.0 KB');
  expect(view.text).not.toContain('Avg. 3.0 KB');
});

it('keeps unchanged and reserved files out of the scan result headline', async () => {
  await renderScan({ processedFiles: 7000, skippedFiles: 7000, reservedRoots: ['_internal'] });
  expect(view.text).toEqual(['Scan complete', 'No new files found.', '7,000', 'Files checked']);
  await openDetails();
  expect(view.text).toContain('No new files found.');
  expect(view.text).toContain('Unchanged or skipped files');
  expect(view.text.join(' ')).toContain('_internal');
});

it('distinguishes a rebuilt index from new files', async () => {
  await renderScan({ reset: true, processedFiles: 4, indexedFiles: 4 });
  expect(view.text).toEqual(['Scan complete', '4', 'Files added back to Gallery', '4', 'Files checked']);
  expect(view.button).toBeUndefined();
});

it('opens a modal with the headline, all counts, operation, failed paths and reasons', async () => {
  await renderScan({
    mode: 'index-and-organize',
    imageFiles: 96,
    sidecarFiles: 4,
    processedFiles: 100,
    indexedFiles: 10,
    movedItems: 7,
    failedItems: 1,
    failures: [{ path: 'album/file.jpg', messageKey: 'api.galleryScanOrganizeFailed' }],
    unknownRoots: ['unknown-folder'],
  });
  expect(view.text).toEqual([
    'Scan finished with issues',
    '1',
    'Files with errors',
    '1',
    'Unrecognized locations',
    '10',
    'Files added to Gallery',
  ]);
  await openDetails();
  expect(view.dialog).toBe('Scan finished with issues');
  expect(view.text).toContain('Find and organize new files');
  expect(view.text).toContain('Files added to Gallery');
  expect(view.text).toContain('Files checked');
  expect(view.text).toContain('Items organized');
  expect(view.text).toContain('Related files');
  expect(view.text).toContain('Photo and video files');
  expect(view.text).toContain('album/file.jpg');
  expect(view.text).toContain("Gallery couldn't organize this item.");
  expect(view.text.join(' ')).toContain('unknown-folder');
});

const metrics = [
  ['Uploaded', 8],
  ['Failed', 3],
  ['Skipped', 2],
  ['Canceled', 1],
];

it('offers a modal for additional metrics even without custom details', async () => {
  await renderSummary(createElement(SummaryCard, { title: 'Uploads', metrics }));
  expect(view.text).not.toContain('Canceled');
  await openDetails();
  expect(view.dialog).toBe('Uploads');
  expect(view.text).toEqual(['Uploaded', '8', 'Failed', '3', 'Skipped', '2', 'Canceled', '1']);
});

it('shows everything in an existing dialog without replacing it', async () => {
  await renderSummary(createElement(SummaryCard, { title: 'Uploads', metrics, inModal: true }));
  expect(view.text).toContain('Canceled');
  expect(view.button).toBeUndefined();
});

it('reports a stopped scan without implying that the library is up to date', async () => {
  await renderScan({ status: 'failed', errorKey: 'api.galleryScanFailed' });
  expect(view.text).toEqual(['Scan failed', "The Gallery scan couldn't finish."]);
});
