import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createContext, createElement, useContext, useEffect, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { getFileKey } from '../src/utils/file-pages';

async function setup(os = 'android') {
  vi.resetModules();
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const root = createTestRoot(() => {
    client.clear();
    vi.useRealTimers();
  });
  vi.stubGlobal('requestAnimationFrame', (callback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('window', Object.assign(new EventTarget(), window));
  vi.stubGlobal('document', new EventTarget());
  const groups = [
    { id: 'one', name: 'One' },
    { id: 'two', name: 'Two' },
  ];
  const servers = ['a', 'b'].map((id) => ({
    id,
    label: id.toUpperCase(),
    client: {
      account: { id: 'user', role: 'owner' },
      groups: { findAll: vi.fn(async () => groups) },
      files: {
        findAll: vi.fn(async ({ items }) =>
          items.map(({ groupId, path }) => ({
            groupId,
            isDirectory: true,
            name: 'same',
            uri: path ? path + '/same' : 'same',
          }))
        ),
        search: vi.fn(async ({ groupIds }) =>
          groupIds.map((groupId) => ({
            groupId,
            isDirectory: true,
            name: 'hit',
            uri: 'same/hit',
          }))
        ),
      },
    },
  }));
  const connections = { servers, filteredServers: servers };
  const panes = new Set();
  const context = createContext();
  const Container = ({ children }) => children;
  const empty = () => null;
  const screen = { width: 1200 };
  let back, modal;
  function Panel({ children, onTouchStart }) {
    const [pane] = useState({});
    pane.activate = onTouchStart;
    useEffect(() => {
      panes.add(pane);
      return () => panes.delete(pane);
    }, [pane]);
    return createElement(context.Provider, { value: pane }, children);
  }
  const View = (props) => {
    if (props.style?.flexDirection) screen.direction = props.style.flexDirection;
    return props.onTouchStart ? createElement(Panel, props) : props.children;
  };
  vi.doMock('styled-components/native', () => ({ default: { View: () => View, Pressable: () => empty } }));
  vi.doMock('react-native', () => ({
    View,
    AppState: { addEventListener: () => ({ remove() {} }) },
    Platform: { OS: os },
    Dimensions: { get: () => screen },
    BackHandler: {
      addEventListener: (_, fn) => {
        back = fn;
        return {
          remove: () => {
            back = undefined;
          },
        };
      },
    },
    FlatList: (props) => {
      useContext(context).results = props;
      return null;
    },
  }));
  vi.doMock('react-native-gesture-handler', () => ({
    Gesture: {
      Pan() {
        const pan = {};
        for (const name of ['runOnJS', 'maxPointers', 'activateAfterLongPress', 'onStart', 'onUpdate', 'onFinalize']) {
          pan[name] = (value) => {
            pan[name] = value;
            return pan;
          };
        }
        return pan;
      },
    },
  }));
  vi.doMock('expo-router', () => ({ useIsFocused: () => true }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native', () => ({
    theme: { breakpointNumbers: { sm: 768 }, spacing: {}, colors: { surface: {}, text: {}, neutral: {} } },
    useThemeColors: () => ({ primary: {} }),
    useModal: () => ({
      openModal: (element) => {
        modal = element;
      },
    }),
    Icon: new Proxy({}, { get: () => empty }),
    Text: Object.assign(() => null, { S: empty }),
    Checkbox: empty,
    InputIconButton: empty,
    EmptyState: empty,
    LoadingState: empty,
    Input: (props) => {
      useContext(context).input = props;
      return null;
    },
    Button: (props) => {
      useContext(context)[props.accessibilityLabel] = props.onPress;
      return null;
    },
  }));
  vi.doMock('@/components/base-layout', () => ({
    BaseLayout: ({ header, renderList }) => createElement(Container, null, header(), renderList()),
    BaseLayoutHeaderActions: Container,
  }));
  vi.doMock('@/components/layout', () => ({ TitleDetails: Container }));
  const { useFileSelection } = await import('../src/hooks/useFileSelection');
  vi.doMock('@/components/FileList', () => ({
    FileList: ({ list }) => {
      const pane = useContext(context);
      pane.list = list;
      pane.selection = useFileSelection(list);
      return null;
    },
  }));
  vi.doMock('@/components/breadcrumb', () => ({ Breadcrumb: empty }));
  vi.doMock('@/components/ArchiveButton', () => ({ ArchiveButton: empty }));
  vi.doMock('@/components/ServerErrors', () => ({ ServerErrors: empty }));
  vi.doMock('@/components/dropdowns/FileAdd.dropdown', () => ({ FileAddDropdown: empty }));
  vi.doMock('@/components/dropdowns/PageOptions.dropdown', () => ({ PageOptionsDropdown: empty }));
  vi.doMock('@/components/modals/FileRemove.modal', () => ({ FileRemoveModal: empty }));
  vi.doMock('@/components/modals/FileMoveCopy.modal', () => ({ FileMoveCopyModal: empty }));
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));
  for (const name of [
    'hooks/useFileList',
    'hooks/useGroupList',
    'hooks/useFileSearch',
    'utils/file-pages',
    'utils/list-state',
  ])
    vi.doMock('@/' + name, () => vi.importActual('../src/' + name));

  const { default: Files } = await import('../src/app/(tabs)/files');
  async function change(action) {
    await act(async () => {
      action();
    });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    await act(async () => vi.advanceTimersByTimeAsync(10));
  }
  const render = () => change(() => root.render(createElement(QueryClientProvider, { client }, createElement(Files))));
  await render();
  return {
    screen,
    panes,
    render,
    change,
    client,
    connections,
    servers,
    get back() {
      return back;
    },
    get modal() {
      return modal;
    },
  };
}

function mountRows(pane, first = 0) {
  const { selection } = pane;
  const viewport = {
    scrollTop: 0,
    scrollHeight: 300,
    getBoundingClientRect: () => ({ top: 100, bottom: 300, height: 200 }),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
  };
  selection.listRef.current = {
    getNativeScrollRef: () => viewport,
    scrollToOffset: ({ offset }) => {
      viewport.scrollTop = offset;
    },
  };
  const mount = (index) => {
    const key = getFileKey(pane.list.items[index]);
    selection.register(index, key, {
      getBoundingClientRect() {
        const top = 100 + (index - first) * 50 - viewport.scrollTop;
        return { top, bottom: top + 45, height: 45 };
      },
    });
  };
  for (let index = first; index < pane.list.items.length; index++) mount(index);
  const target = (index) => {
    const item = pane.list.items[index];
    const key = getFileKey(item);
    return selection.target({ index, key, selected: pane.list.selectedKeys.has(key) }, (toggle) =>
      pane.list.handleItemClick(item, toggle)
    );
  };
  return { target, viewport, mount };
}

const pointer = (clientY) => ({
  pointerId: 7,
  pointerType: 'mouse',
  button: 0,
  buttons: 1,
  isPrimary: true,
  clientX: 20,
  clientY,
});
const dispatch = (type, y, x = 20, buttons = type === 'pointermove' ? 1 : 0) =>
  window.dispatchEvent(Object.assign(new Event(type), pointer(y), { clientX: x, buttons }));
const wait = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

it('toggles with Ctrl or Cmd and sweeps only the starting pane, including skipped and already selected rows', async () => {
  const { panes, change } = await setup('web');
  const [left] = panes;
  await change(left['files.splitPane']);
  const [, right] = panes;
  const { target, viewport } = mountRows(left);
  const tap = (index, modifiers = {}) =>
    change(() => {
      target(index).onPointerDown({ nativeEvent: { ...pointer(125 + 50 * index), ...modifiers } });
      dispatch('pointerup', 125 + 50 * index);
      target(index).onPress({ nativeEvent: { detail: 1, ...modifiers } });
    });
  for (const modifier of ['ctrlKey', 'metaKey']) {
    await tap(1, { [modifier]: true });
    expect(left.list.selectedItems).toEqual([left.list.items[1]]);
    await tap(1);
    expect(left.list.selectedItems).toEqual([]);
    expect(left.list.folder).toBeUndefined();
  }
  await tap(1, { ctrlKey: true });
  target(0).onPointerDown({ nativeEvent: pointer(125) });
  await wait(330);
  expect(left.list.selectedItems).toHaveLength(2);
  await change(() => {
    dispatch('pointermove', 280, 900);
    dispatch('pointermove', 125);
    dispatch('pointerup', 125);
    target(0).onPress({ nativeEvent: { detail: 1 } });
  });
  expect(left.list.selectedItems).toEqual(left.list.items);
  expect(right.list.selectedItems).toEqual([]);
  expect(viewport.scrollTop).toBe(0);
  await tap(3);
  target(1).onPointerDown({ nativeEvent: pointer(175) });
  await wait(330);
  await change(() => {
    dispatch('pointermove', 300);
    dispatch('pointerup', 300);
    target(1).onPress({ nativeEvent: { detail: 1 } });
  });
  expect(left.list.selectedItems).toEqual(left.list.items.slice(0, 3));
});

it('ignores hover after release, even if the browser misses pointerup', async () => {
  const { panes, change } = await setup('web');
  const [pane] = panes;
  const { target, viewport } = mountRows(pane);
  for (const release of [true, false]) {
    target(1).onPointerDown({ nativeEvent: pointer(175) });
    await wait(340);
    await change(() => dispatch('pointermove', 225));
    if (release) dispatch('pointerup', 225);
    await change(() => dispatch('pointermove', 299, 20, 0));
    await wait(350);
    expect(pane.list.selectedItems).toEqual(pane.list.items.slice(1, 3));
    expect(viewport.scrollTop).toBe(0);
    await change(pane.list.handleClearSelection);
  }
});

it('never arms a long press during repeated Ctrl or Cmd clicks', async () => {
  const { panes, change } = await setup('web');
  const [pane] = panes;
  const { target, viewport } = mountRows(pane);
  for (const index of [0, 1, 2]) {
    const event = { ...pointer(125 + 50 * index), ctrlKey: index !== 1, metaKey: index === 1 };
    target(index).onPointerDown({ nativeEvent: event });
    await wait(350);
    await change(() => {
      dispatch('pointerup', event.clientY);
      target(index).onPress({ nativeEvent: { ...event, detail: 1 } });
      dispatch('pointermove', 299, 20, 0);
    });
    expect(pane.list.selectedItems).toEqual(pane.list.items.slice(0, index + 1));
  }
  expect(viewport.setPointerCapture).not.toHaveBeenCalled();
});

it('abandons a quick swipe and stops dragging on cancellation or window blur', async () => {
  const { panes, change } = await setup('web');
  const [pane] = panes;
  const { target, viewport } = mountRows(pane);
  target(0).onPointerDown({ nativeEvent: pointer(125) });
  dispatch('pointermove', 250);
  await wait(400);
  expect(pane.list.selectedItems).toEqual([]);
  for (const end of ['pointercancel', 'blur']) {
    target(3).onPointerDown({ nativeEvent: pointer(290) });
    await wait(380);
    dispatch(end, 290);
    const stopped = viewport.scrollTop;
    expect(stopped).toBeGreaterThan(0);
    dispatch('pointermove', 100);
    await wait(100);
    expect(viewport.scrollTop).toBe(stopped);
    expect(pane.list.selectedItems).toEqual([pane.list.items[3]]);
    await change(pane.list.handleClearSelection);
    viewport.scrollTop = 0;
  }
});

it('keeps the press-time intent when selection changes or the header shifts rows', async () => {
  const { panes, change } = await setup('web');
  const [pane] = panes;
  const { target, viewport } = mountRows(pane);
  target(1).onPointerDown({ nativeEvent: pointer(175) });
  await change(() => pane.list.handleSelectItem(pane.list.items[1]));
  await wait(300);
  // The new header places the previous row under the pointer.
  pane.selection.register(0, getFileKey(pane.list.items[0]), {
    getBoundingClientRect: () => ({ top: 150, bottom: 195, height: 45 }),
  });
  await wait(32);
  expect(pane.list.selectedItems).toEqual([pane.list.items[1]]);
  await change(() => dispatch('pointermove', 250));
  const slow = viewport.scrollTop;
  expect(slow).toBeGreaterThan(0);
  await change(() => dispatch('pointermove', 299));
  expect(viewport.scrollTop - slow).toBeGreaterThan(slow);
  expect(pane.list.selectedItems).toEqual(pane.list.items.slice(1));
  await change(() => pane.list.openFolder(pane.list.items[0]));
  const stopped = viewport.scrollTop;
  await wait(100);
  expect(viewport.scrollTop).toBe(stopped);
  expect(pane.list.selectedKeys.size).toBe(0);
});

it('continues a native hold across a page boundary after the original row unmounts', async () => {
  const { panes, servers, client, change } = await setup();
  const [pane] = panes;
  const files = Array.from({ length: 64 }, (_, i) => ({ name: String(100 + i), uri: String(i), groupId: 'one' }));
  servers[0].client.files.findAll.mockImplementation(async ({ skip, take }) => files.slice(skip, skip + take));
  servers[1].client.files.findAll.mockResolvedValue([]);
  await change(() => client.invalidateQueries({ queryKey: ['files'] }));
  expect(pane.list.items).toHaveLength(60);
  const { target, viewport, mount } = mountRows(pane, 56);
  viewport.scrollHeight = 200;
  const pan = pane.selection.gesture;
  target(56).onTouchStart();
  await change(() => {
    pan.onStart({ absoluteY: 125 });
    pan.onUpdate({ absoluteY: 299 });
  });
  expect(pane.list.selectedItems).toEqual(pane.list.items.slice(56));
  pane.selection.register(56, '', null);
  await change(pane.list.loadMore);
  expect(pane.list.items).toHaveLength(64);
  for (let index = 60; index < 64; index++) mount(index);
  viewport.scrollHeight = 400;
  await wait(160);
  expect(pane.list.selectedItems).toEqual(pane.list.items.slice(56, 63));
  pan.onUpdate({ absoluteY: 101 });
  const offset = viewport.scrollTop;
  await wait(32);
  expect(viewport.scrollTop).toBeLessThan(offset);
  pan.onFinalize();
  const stopped = viewport.scrollTop;
  await wait(100);
  expect(viewport.scrollTop).toBe(stopped);
  await change(() => pane.list.openFolder({ serverId: 'a', groupId: 'one', uri: 'other' }));
  expect(pane.list.selectedKeys.size).toBe(0);
});

it('chooses the web split direction when opening and keeps it until closed', async () => {
  const { screen, panes, change, render } = await setup('web');
  const [first] = panes;
  screen.width = 768;
  await change(first['files.splitPane']);
  expect(screen.direction).toBe('column');
  screen.width = 769;
  await render();
  expect(screen.direction).toBe('column');
  await change(first['files.closePane']);
  const [remaining] = panes;
  await change(remaining['files.splitPane']);
  expect(screen.direction).toBe('row');
});

it('keeps keyed panes independent through search, selection, Back, loss of access and closing either side', async () => {
  const app = await setup();
  const { screen, panes, render, change, client, connections, servers } = app;
  const [left] = panes;
  expect(left.list.items).toHaveLength(4);
  await change(() => left.list.handleToggleIncludedGroup({ serverId: 'b', id: 'two' }));
  await change(() => left.list.handleSort('size'));
  await change(() =>
    left.list.handleItemClick(left.list.items.find((item) => item.serverId === 'a' && item.groupId === 'two'))
  );
  expect(left.list.items).toMatchObject([{ serverId: 'a', groupId: 'two', uri: 'same/same' }]);
  await change(left.list.handleSelectAll);
  await change(left['files.splitPane']);
  expect(screen.direction).toBe('column');
  const [, right] = panes;
  expect(right.list.view).toEqual(left.list.view);
  expect(right.list.selectedItems).toEqual([]);
  expect(left.list.selectedItems).toHaveLength(1);
  await change(right.list.handleSelectAll);
  await change(right['trashActions.move']);
  await change(app.modal.props.onSuccess);
  expect(right.list.selectedItems).toEqual([]);
  expect(left.list.selectedItems).toHaveLength(1);
  servers[0].client.files.findAll.mockResolvedValueOnce([
    { groupId: 'two', isDirectory: true, name: 'same', uri: 'same/same' },
    { groupId: 'two', isDirectory: true, name: 'new', uri: 'same/new' },
  ]);
  await change(() => client.invalidateQueries({ queryKey: ['files', 'a', 'same'] }));
  expect(right.list.items.map((item) => item.name)).toEqual(['new', 'same']);
  expect(left.list.items).toEqual(right.list.items);
  expect(left.list.selectedItems).toHaveLength(1);
  await change(() => right.input.onChangeText('hit'));
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(servers[0].client.files.search).toHaveBeenCalledExactlyOnceWith({ query: 'hit', groupIds: ['two'] });
  expect(servers[1].client.files.search).not.toHaveBeenCalled();
  await change(() => right.results.renderItem({ item: right.results.data[0] }).props.onPress());
  expect(right.list.folder).toMatchObject({ serverId: 'a', groupId: 'two', path: 'same/hit' });
  await change(right.activate);
  await change(app.back);
  expect(right.list.currentPath).toBe('same');
  await change(app.back);
  expect(app.back).toBeUndefined();
  expect(right.list.items).toHaveLength(3);
  expect(left.list.currentPath).toBe('same');
  // The same search on Home must use the restored filters, including on the same server.
  await change(() => right.input.onChangeText('hit'));
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(servers[0].client.files.search).toHaveBeenLastCalledWith({ query: 'hit', groupIds: ['one', 'two'] });
  expect(servers[1].client.files.search).toHaveBeenCalledExactlyOnceWith({ query: 'hit', groupIds: ['one'] });
  expect(right.results.data).toHaveLength(3);
  await change(() => right.input.onChangeText(''));
  await change(() => right.list.handleSort('name'));
  expect(left.list.comparator.sort).toBe('size');
  connections.filteredServers = [servers[1]];
  await render();
  expect(left.list).toMatchObject({ unavailable: true, canAdd: false, items: [] });
  expect(left.list.folder.serverId).toBe('a');
  expect(right.list.items).toMatchObject([{ serverId: 'b', groupId: 'one' }]);
  await change(left['files.closePane']);
  expect([...panes]).toEqual([right]);
  expect(right.list.comparator.sort).toBe('name');
  await change(right['files.splitPane']);
  const [, last] = panes;
  await change(last['files.closePane']);
  expect([...panes]).toEqual([right]);
  expect(right.list.items).toHaveLength(1);
  connections.filteredServers = [servers[0]];
  await render();
  connections.filteredServers = servers;
  await render();
  expect(right.list.isGroupIncluded({ serverId: 'b', id: 'two' })).toBe(false);
});
