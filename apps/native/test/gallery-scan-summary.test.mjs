import { act, createElement } from 'react';
import { createInstance } from 'i18next';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import en from '../src/i18n/locales/en.json';
import { SummaryCard } from '../src/components/SummaryCard';
import { ServerStorage } from '../src/components/server-storage';
import { GalleryScanSummary } from '../src/components/gallery/GalleryScanSummary';

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
const view = { text: [] };
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => ({ data: view[queryKey[0]], isError: view[queryKey[0]] === null }),
}));
vi.mock('react-native-svg', () => ({
  default: ({ children }) => children,
  Circle: () => null,
  Path: ({ d }) => {
    view.paths.push(d);
    return null;
  },
}));
vi.mock('@/utils/common', () => vi.importActual('../src/utils/common'));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) }));
vi.mock('@/i18n/translate', () => vi.importActual('../src/i18n/translate'));
vi.mock('styled-components/native', () => {
  const styled = (component) => () => component;
  styled.View =
    () =>
    ({ children }) =>
      children;
  return { default: styled };
});
vi.mock('@repo/shared/native', () => {
  const Text = ({ children }) => {
    view.text.push([children].flat().join(''));
    return null;
  };
  const Empty = () => null;
  return {
    Text: { H2: Text, H3: Text, L: Text, M: Text, S: Text },
    useModal: () => ({
      openModal: (modal) => view.root.render(modal),
      closeModal: () => view.root.render(null),
    }),
    Modal: ({ children, accessibilityLabel }) => {
      view.dialog = accessibilityLabel;
      return children;
    },
    ModalTitle: Text,
    ModalButtons: ({ children }) => children,
    Icon: {
      Folder: Empty,
      DatabaseBackup: Empty,
      CircleCheck: Empty,
      TriangleExclamationPoint: Empty,
      OctagonExclamationPoint: Empty,
      Info: Empty,
    },
    Button: (props) => {
      view.button = props;
      return null;
    },
    ProgressBar: ({ value }) => {
      view.progress = value;
      return null;
    },
    theme: {
      baseColors: { blue: {}, green: {}, purple: {}, blush: {}, yellow: {}, slate: {} },
      breakpointNumbers: {},
      spacing: {},
      radius: {},
      borderWeight: {},
      colors: { neutral: {}, primary: {}, surface: {}, text: {}, error: {} },
    },
    useThemeColors: () => ({ primary: {}, error: {}, success: {}, warning: {} }),
  };
});

async function renderSummary(element) {
  view.root = createTestRoot();
  view.text = [];
  view.button = view.progress = view.dialog = undefined;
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
function renderStorage(groups, files, derivatives) {
  view.paths = [];
  view['server-file-storage'] = files;
  view['server-gallery-stats'] = groups && {
    groups,
    totalFiles: groups.reduce((sum, g) => sum + g.totalFiles, 0),
    storageSize: groups.reduce((sum, g) => sum + g.storageSize, 0),
    trash: groups.reduce((sum, g) => ({ bytes: sum.bytes + g.trash.bytes, count: sum.count + g.trash.count }), empty),
    derivatives,
  };
  return renderSummary(createElement(ServerStorage, { server: { id: 'home', client: {} }, focused: true }));
}

it('counts active originals, files, derivatives and both trash sources once', async () => {
  await renderStorage(
    [{ groupId: 'home', storageSize: 6144, totalFiles: 3, trash: { bytes: 512, count: 1 } }],
    [{ groupId: 'home', files: { bytes: 1024, count: 1 }, trash: { bytes: 384, count: 1 } }],
    { thumbnails: { bytes: 128, count: 1 }, previews: empty }
  );
  expect(view.text).toContain('8.0 KB');
  expect(view.text).toContain('75%');
  expect(view.paths).toHaveLength(4);
  expect(view.button).toBeUndefined();
  expect(view.text).toContain('10.9%');
  const details = view.text.slice(view.text.indexOf('Storage by path') + 1);
  const gallery = details.slice(0, details.indexOf('FILES_PATH'));
  const files = details.slice(details.indexOf('FILES_PATH'), details.indexOf('APPDATA_PATH'));
  const appData = details.slice(details.indexOf('APPDATA_PATH'));
  expect(gallery.slice(0, 3)).toEqual(['STORAGE_PATH', '6.5 KB', 'Originals']);
  expect(gallery).toEqual(expect.arrayContaining(['Avg. 2.0 KB', 'Gallery trash', 'Avg. 512.0 B']));
  expect(files.slice(0, 3)).toEqual(['FILES_PATH', '1.4 KB', 'Files']);
  expect(files).toEqual(expect.arrayContaining(['Avg. 1.0 KB', 'File trash', 'Avg. 384.0 B']));
  expect(appData.slice(0, 3)).toEqual(['APPDATA_PATH', '128.0 B', 'Thumbnails']);
  expect(appData).toEqual(expect.arrayContaining(['Avg. 128.0 B', 'Previews', 'Avg. —']));
});

it('shows gallery data during a cold Files measurement and handles zero storage', async () => {
  await renderStorage([], undefined);
  expect(view.text).toContain('0 B');
  expect(view.text).toContain(en.connections.measuring);
  expect(view.paths).toEqual([]);
  expect(view.text).not.toContain('Thumbnails');
  expect(view.text).not.toContain('APPDATA_PATH');
  expect(view.text).not.toContain('FILES_PATH');
});

it('keeps file storage visible when gallery stats fail', async () => {
  await renderStorage(null, [{ groupId: 'home', files: { bytes: 1024, count: 1 }, trash: empty }]);
  expect(view.text).toContain(en.connections.galleryStatsFailed);
  expect(view.text).toContain('1.0 KB');
  expect(view.text).not.toContain('Originals');
});

it('keeps gallery storage visible when file stats fail', async () => {
  await renderStorage([], null);
  expect(view.text).toContain(en.connections.fileStatsFailed);
  expect(view.text).toContain('Originals');
  expect(view.text).not.toContain('Files');
});

it('uses the combined file count across groups without a duplicate group view', async () => {
  const groups = [
    { groupId: 'a', groupName: 'A', storageSize: 1024, totalFiles: 1, totalImages: 1, indexedImages: 0, trash: empty },
    { groupId: 'b', groupName: 'B', storageSize: 9216, totalFiles: 3, totalImages: 2, indexedImages: 2, trash: empty },
  ];
  await renderStorage(groups, []);
  expect(view.text).toContain('Avg. 2.5 KB');
  expect(view.button).toBeUndefined();
  expect(view.text).not.toContain('Avg. 1.0 KB');
  expect(view.text).not.toContain('Avg. 3.0 KB');
});

it('omits the idle panel', async () => {
  await renderScan({ status: 'idle' });
  expect(view.text).toEqual([]);
});

it('shows progress during the scan', async () => {
  await renderScan({ status: 'running', phase: 'hashing', progress: 45, totalFiles: 10, processedFiles: 5 });
  expect(view.progress).toBe(45);
  expect(view.text).toContain('5 of 10 files processed');
  expect(view.button).toBeUndefined();
});

it('keeps unchanged and reserved files out of the scan result headline', async () => {
  await renderScan({ processedFiles: 7000, skippedFiles: 7000, reservedRoots: ['_internal'] });
  expect(view.text).toEqual(['Scan complete', 'No new files to index.', '7,000', 'Files checked']);
  expect(view.progress).toBeUndefined();
  await openDetails();
  expect(view.text).toContain('No new files to index.');
  expect(view.text).toContain('Unchanged or skipped files');
  expect(view.text.join(' ')).toContain('_internal');
});

it('distinguishes a rebuilt index from new files', async () => {
  await renderScan({ reset: true, processedFiles: 4, indexedFiles: 4 });
  expect(view.text).toEqual(['Scan complete', '4', 'Files reindexed', '4', 'Files checked']);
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
    failedFiles: 1,
    failedItems: 1,
    failures: [{ path: 'album/file.jpg', messageKey: 'api.galleryScanOrganizeFailed' }],
    unknownRoots: ['unknown-folder'],
  });
  expect(view.text).toEqual([
    'Scan finished with issues',
    '1',
    'Failed paths',
    '1',
    'Unrecognized locations',
    '10',
    'Files indexed',
  ]);
  await openDetails();
  expect(view.dialog).toBe('Scan finished with issues');
  expect(view.text).toContain('Index and organize new files');
  expect(view.text).toContain('Files indexed');
  expect(view.text).toContain('Files checked');
  expect(view.text).toContain('Items organized');
  expect(view.text).toContain('Sidecar files');
  expect(view.text).toContain('Photo and video files');
  expect(view.text).toContain('album/file.jpg');
  expect(view.text).toContain('This media item could not be organized');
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
  expect(view.text).toEqual(['Uploads', 'Uploaded', '8', 'Failed', '3', 'Skipped', '2', 'Canceled', '1']);
});

it('shows everything in an existing dialog without replacing it', async () => {
  await renderSummary(createElement(SummaryCard, { title: 'Uploads', metrics, inModal: true }));
  expect(view.text).toContain('Canceled');
  expect(view.button).toBeUndefined();
});

it('reports a stopped scan without implying that the library is up to date', async () => {
  await renderScan({ status: 'failed', errorKey: 'api.galleryScanFailed' });
  expect(view.text).toEqual(['Scan failed', 'Gallery scan could not finish']);
});
