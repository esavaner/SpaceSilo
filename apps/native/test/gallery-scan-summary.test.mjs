import { act, createElement } from 'react';
import { createInstance } from 'i18next';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import en from '../src/i18n/locales/en.json';
import { GalleryScanSummary } from '../src/components/gallery/GalleryScanSummary';

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
const view = { text: [] };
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
    Text: { H3: Text, L: Text, S: Text },
    Icon: {
      CircleCheck: Empty,
      TriangleExclamationPoint: Empty,
      OctagonExclamationPoint: Empty,
      ChevronUp: Empty,
      ChevronDown: Empty,
    },
    Button: (props) => {
      view.button = props;
      return null;
    },
    ProgressBar: ({ value }) => {
      view.progress = value;
      return null;
    },
    theme: { spacing: {}, radius: {}, borderWeight: {}, colors: { neutral: {}, surface: {}, text: {}, error: {} } },
    useThemeColors: () => ({ error: {}, success: {}, warning: {} }),
  };
});

async function renderScan(scan) {
  const root = createTestRoot();
  view.text = [];
  view.button = view.progress = undefined;
  await act(async () =>
    root.render(
      createElement(GalleryScanSummary, {
        scan: { status: 'completed', failures: [], reservedRoots: [], unknownRoots: [], ...scan },
      })
    )
  );
}

it('omits the idle panel', async () => {
  await renderScan({ status: 'idle' });
  expect(view.text).toEqual([]);
});

it('shows progress during the scan', async () => {
  await renderScan({ status: 'running', phase: 'hashing', progress: 45, totalFiles: 10, processedFiles: 5 });
  expect(view.progress).toBe(45);
  expect(view.text).toContain('5 of 10 files processed');
});

it('keeps unchanged and reserved files out of the scan result headline', async () => {
  await renderScan({ processedFiles: 7000, skippedFiles: 7000, reservedRoots: ['_internal'] });
  expect(view.text).toEqual(['Scan complete', 'No new files to index.', '7,000', 'Files checked']);
  expect(view.progress).toBeUndefined();
});

it('distinguishes a rebuilt index from new files', async () => {
  await renderScan({ reset: true, processedFiles: 4, indexedFiles: 4 });
  expect(view.text).toEqual(['Scan complete', '4', 'Files reindexed', '4', 'Files checked']);
  expect(view.button).toBeUndefined();
});

it('counts an organization failure once and reveals paths and secondary counts on demand', async () => {
  await renderScan({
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
  expect(view.button.accessibilityState.expanded).toBe(false);
  await act(async () => view.button.onPress());
  expect(view.button.accessibilityState.expanded).toBe(true);
  expect(view.text).toContain('album/file.jpg');
  expect(view.text).toContain('This media item could not be organized');
  expect(view.text).toContain('Items organized · 7');
  expect(view.text.join(' ')).toContain('unknown-folder');
});

it('reports a stopped scan without implying that the library is up to date', async () => {
  await renderScan({ status: 'failed', errorKey: 'api.galleryScanFailed' });
  expect(view.text).toEqual(['Scan failed', 'Gallery scan could not finish']);
});
