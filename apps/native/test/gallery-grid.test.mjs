import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

const local = (id) => ({
  deviceItem: { id, uri: 'content://' + id, modificationTime: 1 },
  type: 'device-photo',
  id,
  serverId: 'device',
  localUri: 'content://' + id,
  badgeStatus: 'local-only',
});
const remote = (id) => ({
  type: 'photo',
  id,
  serverId: 'server',
  accountId: 'a',
  baseUrl: 'https://test',
  thumbnailPath: '/' + id,
  headers: { Authorization: 'first' },
});
const pair = (id) => ({
  ...remote('copy-' + id),
  deviceId: id,
  deviceItem: local(id).deviceItem,
  badgeStatus: 'on-server',
});

async function mountGrid(os = 'android') {
  vi.resetModules();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  const images = new Map();
  const retry = vi.fn(() => null);
  const placeholders = new Set();
  const counts = { mounts: 0, loads: 0, covers: 0, badges: 0, missing: 0 };
  let measure;
  const headings = [];
  const Container = ({ children, onLayout, pointerEvents, style }) => {
    if (onLayout && style) headings.push(onLayout);
    else if (onLayout) measure = onLayout;
    useLayoutEffect(() => {
      if (pointerEvents !== 'none' || !Array.isArray(children)) return;
      const cells = children.map(({ props }) => [style.top + props.style.top, props.style.start]);
      for (const cell of cells) placeholders.add(cell);
      return () => {
        for (const cell of cells) placeholders.delete(cell);
      };
    }, [children, pointerEvents, style]);
    const cover = !children && pointerEvents === 'none';
    useLayoutEffect(() => {
      if (!cover) return;
      counts.covers++;
      return () => {
        counts.covers--;
      };
    }, [cover]);
    return children;
  };
  const counter = (name) =>
    function Count() {
      useLayoutEffect(() => {
        counts[name]++;
        return () => {
          counts[name]--;
        };
      }, []);
      return null;
    };
  const Pressable = ({ children }) => children;
  const styled = Object.assign(() => () => Container, { View: () => Container, Pressable: () => Pressable });
  const gesture = new Proxy({}, { get: () => () => gesture });
  vi.doMock('styled-components/native', () => ({ default: styled, css: () => '' }));
  vi.doMock('react-native', () => ({
    AppState: { addEventListener: () => ({ remove() {} }) },
    Platform: { OS: os },
    View: Container,
  }));
  vi.doMock('react-native-gesture-handler', () => ({ Gesture: gesture, GestureDetector: Container }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native', () => ({
    theme: {
      radius: { 100: '4px' },
      spacing: { 400: '16px' },
      zIndex: {},
      borderWeight: {},
      colors: { surface: {}, primary: {}, neutral: {} },
    },
    useThemeColors: () => ({ success: {}, text: {}, warning: {}, error: {}, surface: { medium: '#ccc' } }),
    outlineOffset: () => '',
    Text: () => null,
    Button: retry,
    Icon: { Cloud: counter('badges'), Smartphone: counter('badges'), FileText: counter('missing') },
  }));
  vi.doMock('@/components/ServerBadge', () => ({ ServerBadge: () => null }));
  vi.doMock('@/utils/gallery-feed-merge', () => vi.importActual('../src/utils/gallery-feed-merge'));
  vi.doMock('@/utils/gallery-window', () => vi.importActual('../src/utils/gallery-window'));
  vi.doMock('@/utils/device-media-status', () => vi.importActual('../src/utils/device-media-status'));
  vi.doMock('expo-image', () => ({
    Image(props) {
      useLayoutEffect(() => {
        counts.mounts++;
      }, []);
      useLayoutEffect(() => {
        counts.loads++;
      }, [props.source]);
      useLayoutEffect(() => {
        images.set(props.source.uri, props);
        return () => {
          images.delete(props.source.uri);
        };
      });
      return null;
    },
  }));
  const { GalleryGrid } = await import('../src/components/gallery/GalleryBrowserGrid');
  const ref = { current: null };
  const scrollMetricsRef = { current: { offsetY: 0, viewportHeight: 700, contentHeight: 4000 } };
  const props = {
    ref,
    scrollMetricsRef,
    virtualize: true,
    columnCount: 3,
    selectedItemKeys: new Set(),
    onVisibleDeviceIds: vi.fn(),
    onScrollToOffset: vi.fn(),
  };
  function renderGroups(galleryGroups, key) {
    act(() => root.render(createElement(GalleryGrid, { ...props, key, galleryGroups })));
    act(() => {
      measure({ nativeEvent: { layout: { width: 300, y: 0 } } });
      for (const heading of headings.splice(0)) heading({ nativeEvent: { layout: { y: 24 } } });
    });
  }
  return {
    images,
    retry,
    placeholders,
    counts,
    props,
    renderGroups,
    render(items, key) {
      renderGroups([{ key: 'all', label: '', items }], key);
    },
    scroll(offsetY) {
      scrollMetricsRef.current.offsetY = offsetY;
      act(() => ref.current.updateViewport());
    },
  };
}

it('replaces Android placeholders with warm pairs across pages and dates without a follow-up scroll', async () => {
  const { renderGroups, scroll, images, props, counts } = await mountGrid();
  const items = Array.from({ length: 127 }, (_, i) => pair(String(i)));
  const page = (end) => {
    renderGroups([
      { key: 'today', label: 'Today', items: items.slice(0, 60) },
      { key: 'yesterday', label: 'Yesterday', items: items.slice(60, end) },
    ]);
  };
  page(80);
  scroll(1200);
  page(127);
  // Two 24px headings and a 16px gap. Only the final offset arrives for each fling.
  for (const [offset, first] of [
    [1764, 51],
    [3364, 99],
    [1764, 51],
    [124, 3],
  ]) {
    scroll(offset);
    const ids = items.slice(first, first + 21).map((item) => item.deviceId);
    expect(props.onVisibleDeviceIds.mock.lastCall[0]).toEqual(ids);
    expect(ids.every((id) => images.has('content://' + id))).toBe(true);
    expect(images.size).toBeLessThanOrEqual(45);
    expect(counts.badges).toBe(images.size);
  }
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
});

it('covers a fast Android fling and reversal before JS moves the warm paired image window', async () => {
  const { render, scroll, images, placeholders, counts, props } = await mountGrid();
  const items = Array.from({ length: 127 }, (_, i) => pair(String(127 - i)));
  props.scrollMetricsRef.current.contentHeight = 4300;
  render(items);
  scroll(1300);
  for (const row of [33, 13]) {
    // The native viewport can travel 20 rows before the next React commit.
    const visible = items.slice(row * 3, (row + 7) * 3).map((item) => item.deviceId);
    const cells = Array.from(placeholders, ([y, x]) => Math.floor(y / 100) * 3 + Math.floor(x / 100));
    expect(cells.every((index) => index < items.length)).toBe(true);
    expect(cells.every((index) => !images.has('content://' + items[index].deviceId))).toBe(true);
    for (let i = 0; i < visible.length; i++) {
      expect(cells).toContain(row * 3 + i);
      expect(images.has('content://' + visible[i])).toBe(false);
    }
    scroll(row * 100);
    expect(props.onVisibleDeviceIds.mock.lastCall[0]).toEqual(visible);
    expect(visible.every((id) => images.has('content://' + id))).toBe(true);
    expect(images.size).toBeLessThanOrEqual(45);
    expect(counts.badges).toBe(images.size);
  }
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('bounds decorative rows independently of loaded photos on %s', async (os) => {
  const { render, scroll, images, placeholders, props } = await mountGrid(os);
  props.scrollMetricsRef.current.contentHeight = 100000;
  render(Array.from({ length: 3000 }, (_, i) => pair(String(i))));
  scroll(50000);
  expect(placeholders.size).toBe(os === 'android' ? 2 * 20 * 3 : 0);
  expect(images.size).toBe(45);
  expect(props.onVisibleDeviceIds.mock.lastCall[0]).toHaveLength(21);
});

it('reveals cached images without a JS load event on rapid reversal and warm reopen', async () => {
  const { render, scroll, images, counts, props } = await mountGrid();
  const items = Array.from({ length: 120 }, (_, i) => [local, remote, pair][i % 3](String(i)));
  render(items);
  expect(images.size).toBe(33);
  expect(counts.badges).toBe(22);
  scroll(100);
  expect(counts.mounts).toBe(36);
  scroll(1800);
  expect(images.size).toBe(45);
  expect(images.has('content://0')).toBe(false);
  scroll(0);
  expect(images.size).toBe(33);
  expect(counts.mounts).toBe(36 + 45 + 33);
  expect(counts.loads).toBe(counts.mounts);
  expect(counts.covers).toBe(0);
  expect(images.get('content://0').cachePolicy).toBe('memory');
  expect(images.get('https://test/1').cachePolicy).toBe('memory-disk');
  expect(images.get('content://2').source.headers).toBeUndefined();
  expect(images.has('https://test/copy-2')).toBe(false);
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
  render(items, 'reopen');
  expect(counts.covers).toBe(0);
  expect(counts.badges).toBe(22);
});

it('keeps the mounted local photo through verification and isolates fallback errors by source and account', async () => {
  const { render, images, counts, retry } = await mountGrid();
  render([local('one')]);
  const original = images.get('content://one');
  render([{ ...pair('one'), thumbnailPending: true }]);
  expect(counts.mounts).toBe(1);
  expect(counts.loads).toBe(1);
  expect(images.get('content://one').source).toBe(original.source);
  act(() => original.onError());
  expect(images.size).toBe(0);
  expect(counts.missing).toBe(0);
  render([pair('one')]);
  const thumbnail = images.get('https://test/copy-one');
  expect(thumbnail.source.headers.Authorization).toBe('first');
  render([{ ...pair('one'), accountId: 'b', headers: { Authorization: 'second' } }]);
  act(() => thumbnail.onError());
  const current = images.get('https://test/copy-one');
  expect(current.source.headers.Authorization).toBe('second');
  expect(current.source.cacheKey).not.toBe(thumbnail.source.cacheKey);
  expect(current.recyclingKey).not.toBe(thumbnail.recyclingKey);
  expect(current.source.cacheKey).not.toContain('second');
  retry.mockClear();
  act(() => current.onError());
  expect(retry.mock.lastCall[0].children).toBe('retry');
  expect(images.size).toBe(0);
  render([{ ...pair('one'), accountId: 'b', headers: { Authorization: 'renewed' } }]);
  expect(images.get('https://test/copy-one').source.headers.Authorization).toBe('renewed');
  expect(counts.missing).toBe(0);
  retry.mockClear();
  render([local('two')]);
  act(() => images.get('content://two').onError());
  expect(images.size).toBe(0);
  act(() => retry.mock.lastCall[0].onPress());
  expect(images.has('content://two')).toBe(true);
  render([{ ...local('missing'), deviceItem: { id: 'missing', uri: null } }]);
  expect(counts.missing).toBe(1);
});

it('resets the recycled image and ignores a late local failure after an edit at the same URI', async () => {
  const { render, images, counts } = await mountGrid();
  const item = local('edited');
  render([item]);
  const old = images.get(item.localUri);
  render([{ ...item, deviceItem: { ...item.deviceItem, modificationTime: 2 } }]);
  act(() => old.onError());
  const edited = images.get(item.localUri);
  expect(edited.recyclingKey).not.toBe(old.recyclingKey);
  expect(edited.source.cacheKey).not.toBe(old.source.cacheKey);
  expect(counts.mounts).toBe(2);
  expect(counts.missing).toBe(0);
});

it('preserves the visible photo when a row of duplicates merges above it during reversal', async () => {
  const { render, scroll, images, props } = await mountGrid();
  const items = Array.from({ length: 120 }, (_, i) => local(String(i)));
  render([remote('copy-0'), remote('copy-1'), remote('copy-2'), ...items]);
  scroll(2100);
  scroll(1115);
  const anchor = images.get('content://30');
  expect(anchor).toBeDefined();
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
  render([pair('0'), pair('1'), pair('2'), ...items.slice(3)]);
  expect(props.onScrollToOffset).toHaveBeenCalledExactlyOnceWith(1015);
  expect(images.get('content://30').source).toBe(anchor.source);
  expect(props.onVisibleDeviceIds.mock.lastCall[0][0]).toBe('30');
});
