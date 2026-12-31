import { act, createElement, useLayoutEffect } from 'react';
import { advance, createTestRoot, gestureBuilder } from '../fixtures/react-root.mjs';
import { expect, it, vi } from 'vitest';

const local = (id) => ({
  deviceItem: { id, platformAssetId: id, uri: 'content://' + id, modificationTime: 1 },
  type: 'device-photo',
  id,
  serverId: 'device',
  badgeStatus: 'local-only',
});
const remote = (id) => ({
  type: 'photo',
  id,
  serverId: 'server',
  accountId: 'a',
  thumbnailVersion: 'v1',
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

async function mountGrid(os = 'android', isTV = false) {
  vi.resetModules();
  const root = createTestRoot();
  if (os === 'web') {
    const events = { addEventListener() {}, removeEventListener() {} };
    vi.stubGlobal('document', events);
    Object.assign(window, events, {
      location: { search: isTV ? '?tv=1' : '' },
      matchMedia: vi.fn(() => ({ ...events, matches: false })),
    });
  }

  const images = new Map();
  const retry = vi.fn(() => null);
  const placeholders = new Set();
  const badges = [];
  const counts = { mounts: 0, loads: 0, covers: 0, badges: 0, missing: 0, headings: 0 };
  let measure;
  const headings = [];
  let minHeight;
  const Container = ({ children, onLayout, pointerEvents, style, collapsable, ref }) => {
    if (collapsable === false && onLayout) {
      ref.current = { measureInWindow: (callback) => callback(0, 0) };
      measure = onLayout;
      minHeight = style?.minHeight ?? 0;
    } else if (onLayout) headings.push(onLayout);
    useLayoutEffect(() => {
      if (pointerEvents !== 'none' || style?.top == null || !Array.isArray(children)) return;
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
  const counter = (name, badge) =>
    function Count({ color }) {
      if (badge) badges.push([badge, color]);
      useLayoutEffect(() => {
        counts[name]++;
        return () => {
          counts[name]--;
        };
      }, []);
      return null;
    };
  const tiles = new Map();
  const Pressable = ({ children, ...props }) => {
    const label = props.accessibilityLabel?.split(',')[0];
    useLayoutEffect(() => {
      if (!label || props.tabIndex === -1) return;
      tiles.set(label, props);
      return () => tiles.delete(label);
    });
    return children;
  };
  const styled = Object.assign(() => () => Container, { View: () => Container, Pressable: () => Pressable });
  const pans = [];
  const Pan = () => {
    const gesture = gestureBuilder();
    pans.push(gesture.callbacks);
    return gesture;
  };
  vi.doMock('styled-components/native', () => ({ default: styled, css: () => '' }));
  vi.doMock('react-native', () => ({
    AppState: { addEventListener: () => ({ remove() {} }) },
    I18nManager: { isRTL: false },
    Platform: { OS: os },
    View: Container,
  }));
  vi.doMock('react-native-gesture-handler', () => ({ Gesture: { Pan }, GestureDetector: Container }));
  vi.doMock('react-i18next');
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../../../shared/src/components/tv-focus.tsx')),
    ...(await import('../fixtures/theme.mjs')),
    Text: counter('headings'),
    Button: retry,
    Icon: {
      Check: () => null,
      FileText: counter('missing'),
      Cloud: counter('badges', 'Cloud'),
      CloudAlert: counter('badges', 'CloudAlert'),
      CloudOff: counter('badges', 'CloudOff'),
      Smartphone: counter('badges', 'Smartphone'),
      Users: counter('badges', 'Users'),
    },
  }));
  vi.doMock('@/components/ServerBadge', () => ({ ServerBadge: () => null }));
  vi.doMock('@/hooks/useShelfList', () => ({ getShelfKey: (item) => item.serverId + ':' + item.shelfId }));
  function useImage(uri, props) {
    useLayoutEffect(() => {
      counts.mounts++;
    }, []);
    useLayoutEffect(() => {
      counts.loads++;
    }, [props.source]);
    useLayoutEffect(() => {
      images.set(uri, props);
      return () => images.delete(uri);
    });
  }
  vi.doMock('expo', () => ({
    requireNativeView: () =>
      function Phone({ asset, onError }) {
        useImage('content://' + asset.id, { asset, onError, source: asset });
        return null;
      },
  }));
  vi.doMock('expo-image', () => ({
    Image(props) {
      useImage(props.source.uri, props);
      return null;
    },
  }));
  const { GalleryGrid } = await import('@/components/gallery/GalleryBrowserGrid');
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
    root.render(createElement(GalleryGrid, { ...props, key, galleryGroups }));
    act(() => {
      measure({ nativeEvent: { layout: { width: 300, y: 0 } } });
      for (const heading of headings.splice(0)) heading({ nativeEvent: { layout: { y: 24 } } });
    });
  }
  return {
    get minHeight() {
      return minHeight;
    },
    images,
    tiles,
    pans,
    retry,
    placeholders,
    counts,
    badges,
    props,
    renderGroups,
    render(items, key) {
      renderGroups([{ key: 'all', label: '', items }], key);
    },
    scroll(offsetY) {
      const { contentHeight, viewportHeight } = scrollMetricsRef.current;
      scrollMetricsRef.current = { offsetY, contentHeight, viewportHeight };
      act(() => ref.current.updateViewport());
    },
  };
}

it('returns web TV focus to the requested tile and leaves subsequent navigation alone', async () => {
  const { render, props, tiles } = await mountGrid('web', true);
  const items = ['first', 'second'].map((name) => ({ ...remote(name), name }));
  render(items);
  const focus = vi.fn();
  tiles.get('second').ref({ focus });
  props.preferredItemKey = 'server:second';
  render(items);
  expect(focus).toHaveBeenCalledOnce();
  props.preferredItemKey = undefined;
  render(items);
  expect(focus).toHaveBeenCalledOnce();
});

it('reserves green for verified pairs and flags stale, failed and incomplete backups', async () => {
  const { render, badges } = await mountGrid();
  const { colors } = (await import('../fixtures/theme.mjs')).theme;
  render(
    ['on-server', 'stale', 'local-only', 'in-server-trash', 'partially-backed-up', 'failed', 'moved'].map(
      (badgeStatus) => ({ ...local(badgeStatus), badgeStatus })
    )
  );
  expect(badges).toEqual([
    ['Cloud', colors.text.success],
    ['CloudOff', colors.text.warning],
    ['Smartphone', colors.text.muted],
    ['CloudAlert', colors.error.default],
    ['CloudAlert', colors.error.default],
    ['CloudAlert', colors.error.default],
    ['Users', colors.text.default],
  ]);
});

it.each([true, false])(
  'reveals the last photo across date headings in both directions (virtualized %s)',
  async (virtualize) => {
    const { renderGroups, scroll, props, images } = await mountGrid();
    props.virtualize = virtualize;
    const today = Array.from({ length: 28 }, (_, i) => remote(String(i)));
    const yesterday = Array.from({ length: 80 }, (_, i) => pair(String(i)));
    renderGroups([
      { key: 'today', label: 'Today', items: today },
      { key: 'yesterday', label: 'Yesterday', items: yesterday },
    ]);
    const reveal = (photo) => act(() => props.ref.current.revealPhoto(photo));
    reveal(today[0]);
    expect(props.onScrollToOffset).not.toHaveBeenCalled();
    reveal(local('60'));
    // Two headings, a gap and 30 rows, centered in a seven-row viewport.
    const target = 64 + 2700;
    expect(props.onScrollToOffset).toHaveBeenCalledExactlyOnceWith(target);
    expect(images.has('content://60')).toBe(true);
    scroll(target);
    reveal(today[0]);
    expect(props.onScrollToOffset).toHaveBeenLastCalledWith(0);
  }
);

it('keeps the partially visible server photo in place when a delayed page moves it to the previous day', async () => {
  const grid = await mountGrid();
  const { renderGroups, scroll, props, images } = grid;
  const { groupGalleryItems, mergeGalleryPairs } = await import('@/utils/gallery-feed-merge');
  const today = new Date(2026, 11, 14);
  const yesterday = new Date(2026, 11, 13);
  const ids = Array.from({ length: 100 }, (_, i) => String(i + 1));
  const server = ids.map((id) => ({ ...remote('copy-' + id), createdAt: today }));
  const recent = Array.from({ length: 27 }, (_, i) => ({ ...pair(String(101 + i)), createdAt: today }));
  const groups = (items) => groupGalleryItems(items, (date) => ({ key: String(date.getDate()), label: 'Day' }));
  props.scrollMetricsRef.current.contentHeight = 4324;
  renderGroups(groups([...recent, ...server]));
  // The final momentum sample leaves photo 16 partially visible above 19, 20, 21.
  scroll(24 + 14 * 100 + 15);
  expect(images.has('https://test/copy-16')).toBe(true);

  const devices = ids.toReversed().map((id) => ({ ...local(id), createdAt: yesterday }));
  const merged = mergeGalleryPairs(
    [...recent, ...server, ...devices],
    'server',
    Object.fromEntries(ids.map((id) => [id, 'copy-' + id])),
    (photo, device) => ({ ...photo, ...pair(device.id), createdAt: device.createdAt })
  );
  const page = groups(merged);
  expect(page.map((day) => day.items.length)).toEqual([27, 100]);
  renderGroups(page);
  // Two headings, a gap and 37 rows before photo 16. Only six rows remain.
  const target = 64 + 37 * 100 + 15;
  expect(props.onScrollToOffset).toHaveBeenCalledExactlyOnceWith(target);
  const maxOffset = () => Math.max(4364, grid.minHeight) - 700;
  expect(Math.min(target, maxOffset())).toBe(target);
  expect(props.onVisibleDeviceIds.mock.lastCall[0].slice(0, 3)).toEqual(['16', '15', '14']);
  expect(images.has('content://16')).toBe(true);
  expect(images.has('https://test/copy-16')).toBe(false);
  // A native echo or badge render must not drop the extra space or keep growing it.
  scroll(target);
  renderGroups([...page]);
  expect(maxOffset()).toBe(target);
  scroll(target - 300);
  expect(maxOffset()).toBe(3664);
  expect(props.onScrollToOffset).toHaveBeenCalledOnce();
});

it('covers both Android viewports while a delayed page moves a verified photo across days', async () => {
  const { renderGroups, scroll, props, images, placeholders } = await mountGrid();
  const today = Array.from({ length: 27 }, (_, i) => pair(String(101 + i)));
  const older = Array.from({ length: 100 }, (_, i) => String(100 - i));
  const server = ['18', ...older.filter((id) => id !== '18')];
  const page = (count) => {
    const unmatched = server.filter((id) => Number(id) <= 100 - count).map((id) => remote('copy-' + id));
    renderGroups([
      { key: 'today', label: 'Today', items: [...today, ...unmatched] },
      { key: 'yesterday', label: 'Yesterday', items: older.slice(0, count).map(pair) },
    ]);
  };
  const cells = () => Array.from(placeholders, ([y, x]) => Math.floor(y / 100) * 3 + Math.floor(x / 100));
  const rows = (start, count) => Array.from({ length: count * 3 }, (_, i) => start * 3 + i);
  props.scrollMetricsRef.current.viewportHeight = 570;
  props.onFillViewport = vi.fn();
  page(53);
  scroll(24 + 900 + 15);
  expect(images.has('https://test/copy-18')).toBe(true);

  // With 120 of 127 pairs restored, 7 server copies still sort ahead of the older day.
  page(93);
  const target = 64 + (12 + 27) * 100 + 15;
  expect(props.onScrollToOffset).toHaveBeenCalledExactlyOnceWith(target);
  expect(images.has('content://18')).toBe(true);
  expect(images.has('https://test/copy-18')).toBe(false);
  expect(props.onVisibleDeviceIds.mock.lastCall[0]).toEqual(older.slice(81, 93));
  // Until Android applies the scroll, the previous viewport spans both days.
  // Positions are relative to each day. Seven cells in today's last three rows
  // share coordinates with yesterday's normal placeholder buffer.
  expect(cells()).toEqual(expect.arrayContaining(rows(0, 3)));
  for (const cell of rows(9, 3).slice(0, 7)) expect(cells().filter((index) => index === cell)).toHaveLength(2);
  // The target has only four rows. Cover the rest until the last page arrives.
  expect(cells()).toEqual(expect.arrayContaining(rows(31, 2)));
  expect(props.onFillViewport).toHaveBeenCalledOnce();
  scroll(target);
  expect(cells()).not.toContain(0);
  expect(cells()).toEqual(expect.arrayContaining(rows(31, 2)));

  props.onFillViewport = undefined;
  page(100);
  expect(props.onScrollToOffset).toHaveBeenLastCalledWith(64 + (9 + 27) * 100 + 15);
  expect(props.onVisibleDeviceIds.mock.lastCall[0]).toEqual(older.slice(81, 99));
  expect(images.has('content://18')).toBe(true);
  expect(cells()).not.toContain(31 * 3);
});

it('covers the old position until Android scrolls back to a photo that moved up', async () => {
  const { render, scroll, props, images, placeholders } = await mountGrid();
  const items = Array.from({ length: 127 }, (_, i) => pair(String(i)));
  render(items);
  scroll(3500);
  // Seven fewer tiles clamp the native offset to 3300 before the scroll to zero.
  const moved = [...items.slice(105), ...items.slice(0, 98)];
  render(moved);
  expect(props.onScrollToOffset).toHaveBeenCalledExactlyOnceWith(0);
  expect(images.has('content://105')).toBe(true);
  expect(props.onVisibleDeviceIds.mock.lastCall[0]).toEqual(moved.slice(0, 21).map((item) => item.deviceId));
  const previous = () => [...placeholders].filter(([y]) => y >= 3300);
  expect(previous()).toHaveLength(21);
  scroll(0);
  expect(previous()).toHaveLength(0);
});

it('keeps the settled row while the loaded tail shrinks and releases the space as pages fill it', async () => {
  const grid = await mountGrid();
  const { render, scroll, props } = grid;
  const items = Array.from({ length: 90 }, (_, i) => pair(String(i)));
  render(items);
  scroll(2200);
  scroll(1715);
  props.onFillViewport = vi.fn();
  const tail = () => [...grid.placeholders].filter(([y]) => y >= 2000 && y < 2415);
  // Only the rows below the anchor collapse. No scroll command should be necessary.
  render(items.slice(0, 60));
  expect(grid.minHeight).toBe(2415);
  expect(tail()).toHaveLength(15);
  expect(props.onFillViewport).toHaveBeenCalledOnce();
  expect(props.onVisibleDeviceIds.mock.lastCall[0][0]).toBe('51');
  render(items.slice(0, 68));
  expect(grid.minHeight).toBe(2415);
  expect(tail()).toHaveLength(7);
  render(items);
  expect(grid.minHeight).toBe(0);
  expect(tail()).toHaveLength(0);
  expect(props.onVisibleDeviceIds.mock.lastCall[0][0]).toBe('51');
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
  // The actual end of the library must not look like a pending page.
  props.onFillViewport = undefined;
  render(items.slice(0, 60));
  expect(tail()).toHaveLength(0);
});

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

it.each(['android', 'ios', 'web'])(
  'bounds date headings and tiles through the first and last toggle on %s',
  async (os) => {
    const { renderGroups, scroll, images, props, counts } = await mountGrid(os);
    const groups = Array.from({ length: 300 }, (_, i) => ({
      key: String(i),
      label: 'Date',
      items: [remote(String(i))],
    }));
    props.scrollMetricsRef.current.contentHeight = 42000;
    renderGroups(groups);
    scroll(21000);
    const mounted = [...images.keys()];
    expect(mounted).toContain('https://test/150');
    expect(mounted.length).toBeLessThan(14);
    expect(counts.headings).toBeLessThan(45);
    for (const selecting of [true, false]) {
      props.isSelectionMode = selecting;
      props.selectedItemKeys = new Set(selecting ? ['server:150'] : []);
      const mounts = counts.mounts;
      renderGroups([...groups]);
      expect(counts.mounts).toBe(mounts);
      expect([...images.keys()].sort()).toEqual([...mounted].sort());
      expect(props.onScrollToOffset).not.toHaveBeenCalled();
    }
  }
);

async function mountSelectionGrid() {
  const grid = await mountGrid();
  grid.props.scrollViewRef = { current: null };
  grid.props.onToggleItemSelection = vi.fn();
  grid.props.onSelectRange = vi.fn();
  grid.selected = () => grid.props.onSelectRange.mock.calls.flatMap(([items]) => items.map((item) => item.id));
  grid.props.onSelectPhoto = vi.fn();
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  return grid;
}

const scrollView = { getNativeScrollRef: () => ({ measureInWindow: (cb) => cb(0, 0, 300, 700) }) };

it('keeps the first hold selected when release also reports a press', async () => {
  const { render, props, pans, tiles } = await mountSelectionGrid();
  const item = { ...remote('0'), name: '0' };
  props.isSelectionMode = false;
  render([item]);
  const [pan] = pans;
  act(() => {
    pan.onStart({ absoluteX: 50, absoluteY: 50 });
    pan.onFinalize();
    tiles.get('0').onPress();
  });
  expect(props.onSelectRange).toHaveBeenCalledExactlyOnceWith([item]);
  expect(props.onToggleItemSelection).not.toHaveBeenCalled();
  expect(props.onSelectPhoto).not.toHaveBeenCalled();
});

it('adds on reversal from a selected tile, consumes release, and still toggles on the next tap', async () => {
  const { render, props, pans, tiles, selected } = await mountSelectionGrid();
  const items = Array.from({ length: 60 }, (_, i) => ({ ...remote(String(i)), name: String(i) }));
  props.isSelectionMode = true;
  props.selectedItemKeys = new Set(['server:0', 'server:2']);
  props.scrollViewRef.current = scrollView;
  render(items);
  const [pan] = pans;
  act(() => {
    pan.onStart({ absoluteX: 50, absoluteY: 50 });
    for (const x of [150, 250, 150, 50]) pan.onUpdate({ absoluteX: x, absoluteY: 50 });
    pan.onFinalize();
    tiles.get('0').onPress();
  });
  expect(selected()).toEqual(['1']);
  expect(props.onToggleItemSelection).not.toHaveBeenCalled();
  expect(props.onSelectPhoto).not.toHaveBeenCalled();
  act(() => {
    tiles.get('0').onPressIn?.();
    tiles.get('0').onPress();
  });
  expect(props.onToggleItemSelection).toHaveBeenCalledExactlyOnceWith(items[0]);
});

it('fills the range in either direction across dates, skipping unavailable and already selected photos', async () => {
  const { renderGroups, props, pans, selected } = await mountSelectionGrid();
  props.scrollViewRef.current = scrollView;
  props.selectedItemKeys = new Set(['server:2']);
  const photos = Array.from({ length: 10 }, (_, i) => ({ ...remote(String(i)), selectable: i !== 4 }));
  renderGroups([
    { key: 'today', label: 'Today', items: photos.slice(0, 5) },
    { key: 'yesterday', label: 'Yesterday', items: photos.slice(5) },
  ]);
  act(() => {
    pans[6].onStart({ absoluteX: 150, absoluteY: 310 });
    pans[6].onUpdate({ absoluteX: 150, absoluteY: 74 });
  });
  expect(selected().sort()).toEqual(['1', '3', '5', '6']);
  act(() => {
    pans[6].onUpdate({ absoluteX: 150, absoluteY: 410 });
    pans[6].onFinalize();
  });
  expect(selected().sort()).toEqual(['1', '3', '5', '6', '7', '8', '9']);
});

it('keeps extending from both navigation bars while the finger stays still outside the grid', async () => {
  const { render, props, pans, scroll, selected } = await mountSelectionGrid();
  let frame;
  vi.stubGlobal('requestAnimationFrame', (tick) => {
    frame = tick;
    return 1;
  });
  props.scrollViewRef.current = scrollView;
  render(Array.from({ length: 120 }, (_, i) => remote(String(i))));
  const held = pans[10];
  act(() => {
    held.onStart({ absoluteX: 150, absoluteY: 350 });
    held.onUpdate({ absoluteX: 150, absoluteY: 770 });
    frame(16);
  });
  expect(selected().map(Number)).toEqual(Array.from({ length: 10 }, (_, i) => i + 10));
  const firstStep = props.onScrollToOffset.mock.lastCall[0];
  scroll(300);
  act(() => frame(32));
  const down = props.onScrollToOffset.mock.lastCall[0];
  expect(down - firstStep).toBeGreaterThan(firstStep);
  expect(selected().at(-1)).toBe('28');
  act(() => {
    held.onUpdate({ absoluteX: 150, absoluteY: -30 });
    frame(48);
  });
  expect(props.onScrollToOffset.mock.lastCall[0]).toBeLessThan(down);
  scroll(0);
  act(() => {
    frame(64);
    held.onFinalize();
  });
  expect(
    selected()
      .map(Number)
      .sort((a, b) => a - b)
  ).toEqual(Array.from({ length: 28 }, (_, i) => i + 1));
});

it('keeps the held photo and fills crossed placeholders when the next page arrives', async () => {
  const { render, props, pans, selected, images } = await mountSelectionGrid();
  const { galleryTimeline } = await import('@/utils/gallery-timeline');
  const photos = Array.from({ length: 10 }, (_, i) => remote(String(i)));
  props.timeline = galleryTimeline(
    photos.map((item) => ({ ...item, time: 100 - Number(item.id) })),
    [],
    '',
    new Map()
  );
  const page = (items) => {
    props.loadedTiles = new Map(items.map((item) => ['server:' + item.id, item]));
    render([]);
  };
  props.scrollViewRef.current = scrollView;
  page(photos.slice(0, 3));
  const [pan] = pans;
  act(() => {
    pan.onStart({ absoluteX: 50, absoluteY: 50 });
    pan.onUpdate({ absoluteX: 150, absoluteY: 150 });
  });
  expect(selected()).toEqual(['0', '1', '2']);
  page(photos.slice(3));
  expect(images.has('https://test/0')).toBe(true);
  expect(selected()).toEqual(['0', '1', '2', '3', '4']);
  act(() => pan.onFinalize());
  expect(images.has('https://test/0')).toBe(false);
});

it('uses current rows after Camera Roll disappears above a held server photo', async () => {
  const { renderGroups, props, pans, scroll, selected } = await mountSelectionGrid();
  props.scrollViewRef.current = scrollView;
  let frame;
  vi.stubGlobal('requestAnimationFrame', (callback) => {
    frame = callback;
    return 1;
  });
  const photos = Array.from({ length: 60 }, (_, i) => remote(String(i)));
  const day = { key: 'server', label: 'Yesterday', items: photos };
  renderGroups([day, { key: 'local', label: 'Older', items: [local('a')] }]);
  // The day keeps the same children and moves up by a heading, gap and one row.
  renderGroups([{ key: 'local', label: 'Today', items: [local('a')] }, day]);
  renderGroups([day]);
  const [pan] = pans;
  act(() => {
    pan.onStart({ absoluteX: 50, absoluteY: 74 });
    pan.onUpdate({ absoluteX: 150, absoluteY: 224 });
    pan.onUpdate({ absoluteX: 150, absoluteY: 274 });
    pan.onUpdate({ absoluteX: 150, absoluteY: 695 });
    frame(16);
  });
  expect(props.onScrollToOffset).toHaveBeenCalledOnce();
  scroll(1000);
  act(() => {
    frame(32);
    pan.onFinalize();
  });
  expect(selected()).toEqual(Array.from({ length: 50 }, (_, i) => String(i)));
  expect(cancelAnimationFrame).toHaveBeenCalled();
});

it('retains the active long press while auto-scrolling beyond overscan, then releases it', async () => {
  const { render, scroll, images, props, pans } = await mountSelectionGrid();
  props.isSelectionMode = true;
  props.onTouchEnd = vi.fn();
  render(Array.from({ length: 120 }, (_, i) => local(String(i))));
  const first = images.get('content://0').source;
  const [pan] = pans;
  act(() => pan.onStart({ absoluteX: 50, absoluteY: 50 }));
  act(() => pan.onUpdate({ absoluteX: 50, absoluteY: 690 }));
  scroll(1800);
  expect(images.size).toBe(46);
  expect(images.get('content://0').source).toBe(first);
  expect(props.onTouchEnd).not.toHaveBeenCalled();
  expect(props.onSelectRange).toHaveBeenCalledExactlyOnceWith([local('0')]);
  act(() => pan.onFinalize());
  expect(props.onTouchEnd).toHaveBeenCalledOnce();
  expect(images.size).toBe(45);
  expect(images.has('content://0')).toBe(false);
});

it.each(['web', 'android', 'ios'])('keeps visible thumbnails mounted across date handle release on %s', async (os) => {
  const { render, scroll, images, counts, props } = await mountGrid(os);
  const items = Array.from({ length: 120 }, (_, i) => remote(String(i)));
  render(items);
  const first = images.get('https://test/0').source;
  act(() => props.ref.current.setScrubbing(true));
  expect(images.get('https://test/0').source).toBe(first);
  scroll(1800);
  const held = new Map(images);
  expect(held.has('https://test/54')).toBe(true);
  const { mounts, loads } = counts;
  act(() => props.ref.current.setScrubbing(false));
  if (os === 'web') expect(window.matchMedia).toHaveBeenCalledOnce();
  // Only the extra overscan rows should start requests on release.
  const extra = images.size - held.size;
  expect(counts.mounts - mounts).toBe(extra);
  expect(counts.loads - loads).toBe(extra);
  for (const [uri, image] of held) expect(images.get(uri).source).toBe(image.source);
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
  expect(images.has('https://test/copy-2')).toBe(false);
  expect(images.has('content://2')).toBe(true);
  expect(props.onScrollToOffset).not.toHaveBeenCalled();
  render(items, 'reopen');
  expect(counts.covers).toBe(0);
  expect(counts.badges).toBe(22);
});

it.each(['android', 'ios'])(
  'keeps phone pixels through verification and only requests fallback on error on %s',
  async (os) => {
    const { render, images, counts } = await mountGrid(os);
    render([local('one')]);
    const first = images.get('content://one');
    render([
      {
        ...local('one'),
        badgeStatus: 'on-server',
        backupThumbnail: { serverId: 'server', accountId: 'a', uri: 'https://test/copy-one', authorization: 'first' },
      },
    ]);
    render([pair('one')]);
    expect([...images.keys()]).toEqual(['content://one']);
    expect(images.get('content://one').source).toBe(first.source);
    expect(first.source.headers).toBeUndefined();
    expect(counts.loads).toBe(1);
    act(() => first.onError());
    const remote = images.get('https://test/copy-one');
    expect(remote.source.headers.Authorization).toBe('first');
    expect(remote.cachePolicy).toBe('memory-disk');
    render([{ ...pair('one'), thumbnailVersion: 'v2' }]);
    expect(images.get('https://test/copy-one').source.cacheKey).not.toBe(remote.source.cacheKey);
  }
);

it('skips blur for sharp memory and disk hits and removes it when a slow thumbnail displays', async () => {
  const { render, images } = await mountGrid();
  const { Image } = await import('expo-image');
  Image.getCachePathAsync = vi.fn().mockResolvedValueOnce('file:///cached').mockResolvedValue(null);
  vi.useFakeTimers();
  try {
    const show = (id) => render([{ ...remote(id), thumbHash: 'hash' }]);
    show('memory');
    act(() => images.get('https://test/memory').onDisplay());
    await advance(80);
    expect(images.has(undefined)).toBe(false);
    expect(Image.getCachePathAsync).not.toHaveBeenCalled();
    show('disk');
    await advance(80);
    expect(images.has(undefined)).toBe(false);
    show('slow');
    await advance(80);
    expect(images.get(undefined).source.thumbhash).toBe('hash');
    act(() => images.get('https://test/slow').onDisplay());
    expect(images.has(undefined)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the local photo while pending and isolates fallback errors by source and account', async () => {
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
  const old = images.get(item.deviceItem.uri);
  render([{ ...item, deviceItem: { ...item.deviceItem, modificationTime: 2 } }]);
  act(() => old.onError());
  const edited = images.get(item.deviceItem.uri);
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
