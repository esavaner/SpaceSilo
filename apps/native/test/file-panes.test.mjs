import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createContext, createElement, useContext, useEffect, useImperativeHandle, useState } from 'react';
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
  vi.stubGlobal(
    'HTMLElement',
    class extends EventTarget {
      getBoundingClientRect() {
        return { top: 0, bottom: 0, left: 0, right: 0 };
      }
    }
  );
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
  function Panel({ children, onTouchStart, ref }) {
    const [pane] = useState(() => ({ element: new HTMLElement() }));
    useImperativeHandle(ref, () => pane.element, [pane]);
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
    useWindowDimensions: () => screen,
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
    PointerType: { MOUSE: 2 },
    Gesture: {
      Race: (hold, mouse) => Object.assign(hold, { mouse }),
      Pan() {
        const pan = {};
        for (const name of [
          'runOnJS',
          'maxPointers',
          'activateAfterLongPress',
          'onBegin',
          'onStart',
          'onUpdate',
          'onFinalize',
          'manualActivation',
          'onTouchesMove',
        ]) {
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
    theme: {
      breakpointNumbers: { sm: 768 },
      spacing: {},
      borderWeight: {},
      radius: {},
      zIndex: {},
      colors: { primary: {}, surface: {}, text: {}, neutral: {} },
    },
    useThemeColors: () => ({ primary: {}, text: {} }),
    useModal: () => ({
      openModal: (element) => {
        modal = element;
      },
    }),
    Icon: new Proxy({}, { get: () => empty }),
    Text: Object.assign(() => null, { S: empty, Caption: empty }),
    Checkbox: empty,
    EmptyState: empty,
    LoadingState: empty,
    Button: (props) => {
      useContext(context)[props.accessibilityLabel] = props.onPress;
      return null;
    },
  }));
  vi.doMock('@/components/base-layout', () => ({
    BaseLayout: ({ options, action, selection, search, subheader, renderList }) => {
      useContext(context).input = search;
      return createElement(
        Container,
        null,
        selection ? selection.actions : createElement(Container, null, options, action),
        subheader,
        renderList()
      );
    },
  }));
  vi.doMock('@/components/layout', () => ({ Row: Container, TitleDetails: Container }));
  vi.doMock('../src/components/layout', () => ({ Row: Container }));
  const overlay = { show: vi.fn(), drop: vi.fn(), reject: vi.fn() };
  vi.doMock('@/components/FileDragOverlay', () => ({
    FileDragOverlay: ({ drag }) => {
      drag.overlay.current = overlay;
      return null;
    },
  }));
  vi.doMock('@/components/FileList', () => ({
    FileItemDetails: empty,
    FileList: ({ list, selection }) => {
      const pane = useContext(context);
      pane.list = list;
      pane.selection = selection;
      return null;
    },
  }));
  vi.doMock('@/components/breadcrumb', () => ({ Breadcrumb: empty }));
  vi.doMock('@/components/ArchiveButton', () => ({ ArchiveButton: empty }));
  vi.doMock('@/components/ServerErrors', () => ({ ServerErrors: empty }));
  vi.doMock('@/components/dropdowns/Upload.dropdown', () =>
    vi.importActual('../src/components/dropdowns/Upload.dropdown')
  );
  const menu = () => ({
    PageOptionsDropdown: ({ children }) => children({ closeAndRun: (action) => action() }),
    MenuAction: ({ label, onPress }) => {
      useContext(context)[label] = onPress;
      return null;
    },
    PageOptionsSeparator: empty,
    OptionSection: empty,
  });
  vi.doMock('@/components/dropdowns/PageOptions.dropdown', menu);
  vi.doMock('../src/components/dropdowns/PageOptions.dropdown', menu);
  vi.doMock('../src/components/modals/FileCreateFolder.modal', () => ({ FileCreateFolderModal: empty }));
  vi.doMock('../src/components/modals/UploadDetails.modal', () => ({ UploadDetailsModal: empty }));
  vi.doMock('@/components/modals/FileRemove.modal', () => ({ FileRemoveModal: empty }));
  vi.doMock('../src/components/modals/UploadPicker.modal', () => ({ UploadPickerModal: empty }));
  const startUploads = vi.fn();
  vi.doMock('@/providers/FileUploadProvider', () => ({ useFileUpload: () => ({ startUploads }) }));
  vi.doMock('@repo/shared/native/toast', () => ({ toast: { error: vi.fn() } }));
  vi.doMock('@/components/modals/FileMoveCopy.modal', () => ({ FileMoveCopyModal: empty }));
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));
  for (const name of [
    'components/FilePaneUpload',
    'components/GroupBadge',
    'hooks/useFileList',
    'hooks/useFileSelection',
    'hooks/file-drag',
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
    startUploads,
    overlay,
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

it('opens the existing upload queue on demand from the Files Add menu', async () => {
  const screen = await setup();
  const [pane] = screen.panes;
  expect(screen.modal).toBeUndefined();
  await screen.change(pane['uploads.queue']);
  expect(screen.modal.type).toBe((await import('../src/components/modals/UploadDetails.modal')).UploadDetailsModal);
});

function mountRows(pane, first = 0, left = 0) {
  const { selection } = pane;
  pane.element.getBoundingClientRect = () => ({ left, right: left + 300, top: 0, bottom: 300 });
  const viewport = {
    scrollTop: 0,
    scrollHeight: 300,
    getBoundingClientRect: () => ({ left, right: left + 300, top: 100, bottom: 300, height: 200 }),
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
        return { left, right: left + 300, top, bottom: top + 45, height: 45 };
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

it('keeps destinations explicit while hiding redundant personal and single-server badges', async () => {
  const { panes, client, servers, connections, render, change } = await setup('web');
  const [pane] = panes;
  const personal = { serverId: 'a', groupId: 'one' };
  const shared = { serverId: 'a', groupId: 'two' };
  const other = { serverId: 'a', groupId: 'three' };
  await change(() =>
    client.setQueryData(
      ['groups', 'a'],
      [
        { serverId: 'a', id: 'one', name: 'Mine', ownerId: 'user', personal: true },
        { serverId: 'a', id: 'two', name: 'Shared', personal: false },
        { serverId: 'a', id: 'three', name: 'Other', ownerId: 'other', personal: true },
      ]
    )
  );
  expect(pane.list.sourceBadge(personal)).toBe('A');
  expect(pane.list.sourceBadge(shared)).toBe('A · Shared');
  connections.servers = connections.filteredServers = servers.slice(0, 1);
  await render();
  expect(pane.list.sourceBadge(personal)).toBeUndefined();
  expect(pane.list.sourceBadge(shared)).toBe('Shared');
  expect(pane.list.sourceBadge(other)).toBe('Other');
  expect(pane.list.sourceLabel(personal)).toBe('Mine');
  await change(() => pane.list.openFolder({ ...personal, uri: 'work' }));
  expect(pane.list.sourceBadge(pane.list.folder)).toBeUndefined();
  expect(pane.list.folder.label).toBe('Mine');
});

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
    expect(document.dispatchEvent(new Event('dragstart', { cancelable: true }))).toBe(false);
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
  target(0).onPointerDown({ nativeEvent: { ...pointer(125), pointerType: 'touch' } });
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
  pan.onFinalize({}, false);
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
  screen.width = 375;
  await render();
  expect(screen.direction).toBe('column');
  screen.width = 1200;
  await render();
  expect(screen.direction).toBe('row');
});

it('blocks browser drags even before the movement threshold and releases the guard with the pointer', async () => {
  const { panes } = await setup('web');
  const [pane] = panes;
  const { target } = mountRows(pane);
  const browserEvent = (type) => document.dispatchEvent(new Event(type, { cancelable: true }));
  for (const end of ['pointerup', 'pointercancel', 'blur']) {
    target(0).onPointerDown({ nativeEvent: pointer(125) });
    expect(browserEvent('dragstart')).toBe(false);
    expect(browserEvent('selectstart')).toBe(false);
    dispatch(end, 125);
    expect(browserEvent('dragstart')).toBe(true);
    expect(browserEvent('selectstart')).toBe(true);
  }
});

it('routes external files to the receiving pane and asks for a destination at merged Home', async () => {
  const page = await setup('web');
  const { panes, change, startUploads } = page;
  const [left] = panes;
  await change(left['files.splitPane']);
  const [, right] = panes;
  await change(() => right.list.openFolder({ serverId: 'b', groupId: 'two', uri: 'work' }));
  const files = [new File(['a'], 'first.txt'), new File(['b'], 'second.txt')];
  const send = (pane, type, types = ['Files']) => {
    const dataTransfer = { types, files, items: [] };
    const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer });
    pane.element.dispatchEvent(event);
    return event;
  };
  await change(() => {
    expect(send(right, 'dragover', ['text/plain']).defaultPrevented).toBe(false);
    expect(send(right, 'drop', ['text/plain']).defaultPrevented).toBe(false);
    expect(send(right, 'dragover').dataTransfer.dropEffect).toBe('copy');
    expect(send(right, 'drop').defaultPrevented).toBe(true);
  });
  expect(startUploads).toHaveBeenCalledExactlyOnceWith(files, {
    kind: 'file',
    serverId: 'b',
    groupId: 'two',
    path: 'work',
  });
  expect(page.modal).toBeUndefined();
  await change(() => send(left, 'drop'));
  expect(page.modal.props).toMatchObject({ kind: 'file', initialFiles: files });
  expect(startUploads).toHaveBeenCalledTimes(1);
  await change(() => {
    for (const group of left.list.groups) {
      if (group.serverId !== 'a' || group.id !== 'two') left.list.handleToggleIncludedGroup(group);
    }
  });
  await change(() => send(left, 'drop'));
  expect(startUploads).toHaveBeenLastCalledWith(files, { kind: 'file', serverId: 'a', groupId: 'two', path: '' });
  await change(() => right.list.openFolder({ serverId: 'b', groupId: 'missing', uri: 'unavailable' }));
  await change(() => {
    expect(send(right, 'dragover').dataTransfer.dropEffect).toBe('none');
    expect(send(right, 'drop').defaultPrevented).toBe(true);
  });
  expect(startUploads).toHaveBeenCalledTimes(2);
});

it('drags a single unselected row or the full mouse selection and resolves the exact folder on release', async () => {
  const { panes, servers, client, change, overlay } = await setup('web');
  const [pane] = panes;
  servers[0].client.files.findAll.mockResolvedValue([
    { groupId: 'one', name: 'same', uri: 'same', isDirectory: true },
    { groupId: 'one', name: 'a', uri: 'a' },
    { groupId: 'one', name: 'b', uri: 'b' },
  ]);
  servers[1].client.files.findAll.mockResolvedValue([{ groupId: 'one', name: 'same', uri: 'same', isDirectory: true }]);
  await change(() => client.invalidateQueries({ queryKey: ['files'] }));
  const { target } = mountRows(pane);
  const first = pane.list.items.findIndex((item) => item.serverId === 'a' && item.isDirectory);
  const other = 1 - first;
  const drag = (from, to) =>
    change(() => {
      target(from).onPointerDown({ nativeEvent: pointer(125 + from * 50) });
      dispatch('pointermove', 200, 80);
      dispatch('pointerup', 125 + to * 50);
      target(from).onPress({ nativeEvent: { detail: 1 } });
    });
  await change(() => pane.list.handleSelectItem(pane.list.items[2]));
  await drag(3, other);
  expect(overlay.reject).not.toHaveBeenCalled();
  expect(overlay.drop.mock.lastCall[0].targets).toMatchObject([{ serverId: 'b', groupId: 'one', path: 'same' }]);
  await drag(3, first);
  expect(overlay.drop).toHaveBeenCalledWith({
    items: [pane.list.items[3]],
    targets: [expect.objectContaining({ serverId: 'a', groupId: 'one', path: 'same' })],
    onSuccess: undefined,
  });
  expect(pane.list.selectedItems).toEqual([pane.list.items[2]]);
  await change(() => pane.list.handleSelectItem(pane.list.items[3]));
  await drag(2, first);
  expect(overlay.drop.mock.lastCall[0].items).toEqual(pane.list.items.slice(2));
  await change(overlay.drop.mock.lastCall[0].onSuccess);
  expect(pane.list.selectedItems).toEqual([]);
});

it('moves a new native hold across the divider and scrolls only the list under the pointer', async () => {
  const { panes, change, overlay } = await setup();
  const [left] = panes;
  await change(() => left.list.openFolder({ serverId: 'a', groupId: 'one', uri: 'start' }));
  await change(left['files.splitPane']);
  const [, right] = panes;
  await change(() => right.list.handlePathClick('dest'));
  const { target, viewport } = mountRows(left);
  const destination = mountRows(right, 0, 320);
  const pan = left.selection.gesture;
  const start = { absoluteX: 20, absoluteY: 125 };
  const end = { absoluteX: 420, absoluteY: 295 };
  target(0).onTouchStart();
  await change(() => {
    pan.onStart(start);
    pan.onUpdate(end);
    pan.onFinalize(end, true);
  });
  expect(overlay.drop).not.toHaveBeenCalled();
  expect(left.list.selectedItems).toHaveLength(1);
  target(0).onTouchStart();
  await change(() => pan.onStart(start));
  left.selection.register(0, '', null);
  pan.onUpdate({ absoluteX: 310, absoluteY: 295 });
  await wait(50);
  expect(viewport.scrollTop).toBe(0);
  pan.onUpdate(end);
  await wait(100);
  expect(destination.viewport.scrollTop).toBeGreaterThan(0);
  expect(overlay.show.mock.lastCall[0]).toMatchObject({ count: 1, bounds: { left: 320 } });
  await change(() => pan.onFinalize(end, true));
  expect(overlay.drop.mock.lastCall[0].targets).toMatchObject([{ serverId: 'a', groupId: 'one', path: 'dest' }]);
  expect(right.list.selectedItems).toEqual([]);
  expect(overlay.show.mock.lastCall[0]).toBeUndefined();
});

it('drops over files into the other pane and gives folders priority over the pane', async () => {
  const { panes, servers, change, overlay } = await setup('web');
  const [left] = panes;
  await change(() => left.list.openFolder({ serverId: 'a', groupId: 'one', uri: 'start' }));
  await change(left['files.splitPane']);
  const [, right] = panes;
  servers[0].client.files.findAll.mockResolvedValue([
    { groupId: 'one', name: 'child', uri: 'dest/child', isDirectory: true },
    { groupId: 'one', name: 'file', uri: 'dest/file', isDirectory: false },
  ]);
  await change(() => right.list.handlePathClick('dest'));
  const { target } = mountRows(left);
  mountRows(right, 0, 320);
  for (const [y, path, top] of [
    [175, 'dest', 0],
    [125, 'dest/child', 100],
  ]) {
    target(0).onPointerDown({ nativeEvent: pointer(125) });
    await change(() => dispatch('pointermove', y, 400));
    expect(overlay.show.mock.lastCall[0].bounds.top).toBe(top);
    await change(() => dispatch('pointerup', y, 400));
    expect(overlay.drop.mock.lastCall[0].targets).toMatchObject([{ serverId: 'a', groupId: 'one', path }]);
  }
});

it('uses a scoped ancestor and asks for a destination at merged Home until the filters leave one choice', async () => {
  const { panes, change, overlay } = await setup('web');
  const [left] = panes;
  await change(left['files.splitPane']);
  const [, right] = panes;
  await change(() => left.list.openFolder({ serverId: 'a', groupId: 'one', uri: 'work/nested' }));
  const { target } = mountRows(left);
  const rect = (x) => ({ getBoundingClientRect: () => ({ top: 20, bottom: 60, left: x, right: x + 120 }) });
  left.selection.pane.trail.current = rect(0);
  left.selection.pane.crumbs.set('work', rect(0));
  right.selection.pane.container.current = rect(400);
  const drop = (x) =>
    change(() => {
      target(0).onPointerDown({ nativeEvent: pointer(125) });
      dispatch('pointermove', 40, x);
      dispatch('pointerup', 40, x);
    });
  await drop(20);
  expect(overlay.drop.mock.lastCall[0].targets).toMatchObject([{ serverId: 'a', groupId: 'one', path: 'work' }]);
  await drop(450);
  expect(overlay.drop.mock.lastCall[0].targets).toHaveLength(4);
  await change(() => {
    for (const group of right.list.groups) {
      if (group.serverId !== 'a' || group.id !== 'one') right.list.handleToggleIncludedGroup(group);
    }
  });
  await drop(450);
  expect(overlay.drop.mock.lastCall[0].targets).toMatchObject([{ serverId: 'a', groupId: 'one', path: '' }]);
});

it('drags a mixed Home selection into another group and rejects it if either source loses edit access', async () => {
  const { panes, servers, client, change, overlay } = await setup('web');
  const [pane] = panes;
  const groups = [
    { id: 'one', name: 'One', access: 'owner' },
    { id: 'two', name: 'Two', access: 'owner' },
    { id: 'three', name: 'Three', access: 'owner' },
  ].map((group) => ({ ...group, serverId: 'a' }));
  servers[0].client.files.findAll.mockResolvedValue([
    { groupId: 'three', name: 'dest', uri: 'dest', isDirectory: true },
    { groupId: 'one', name: 'file', uri: 'file', isDirectory: false },
    { groupId: 'two', name: 'file', uri: 'file', isDirectory: false },
  ]);
  servers[1].client.files.findAll.mockResolvedValue([]);
  await change(() => {
    client.setQueryData(['groups', 'a'], groups);
    client.invalidateQueries({ queryKey: ['files'] });
  });
  await change(() => {
    pane.list.handleSelectItem(pane.list.items[1]);
    pane.list.handleSelectItem(pane.list.items[2]);
  });
  const { target } = mountRows(pane);
  const drag = () =>
    change(() => {
      target(1).onPointerDown({ nativeEvent: pointer(175) });
      dispatch('pointermove', 125);
      dispatch('pointerup', 125);
    });
  await drag();
  expect(overlay.drop.mock.lastCall[0]).toMatchObject({
    items: [{ groupId: 'one' }, { groupId: 'two' }],
    targets: [{ serverId: 'a', groupId: 'three', path: 'dest' }],
  });
  await change(() => client.setQueryData(['groups', 'a'], [groups[0], { ...groups[1], access: 'read' }, groups[2]]));
  await drag();
  expect(overlay.reject).toHaveBeenCalledWith('files.editRequired');
  expect(overlay.drop).toHaveBeenCalledTimes(1);
});

it('never commits a canceled, out-of-bounds or self-nested mixed-server drag', async () => {
  const { panes, change, overlay } = await setup('web');
  const [pane] = panes;
  const { target } = mountRows(pane);
  await change(pane.list.handleSelectAll);
  for (const end of ['pointercancel', 'blur', 'outside', 'mixed']) {
    await change(() => {
      target(0).onPointerDown({ nativeEvent: pointer(125) });
      dispatch('pointermove', 175);
      if (end === 'pointercancel' || end === 'blur') dispatch(end, 175);
      dispatch('pointerup', 175, end === 'outside' ? 510 : 20);
    });
  }
  expect(overlay.reject).toHaveBeenCalledExactlyOnceWith('files.insideSelection');
  expect(overlay.drop).not.toHaveBeenCalled();
});

it('keeps the native mouse drag alive when the long press fails and stops on cancellation', async () => {
  const { panes, change, overlay } = await setup();
  const [pane] = panes;
  const { target } = mountRows(pane);
  const hold = pane.selection.gesture;
  const mouse = hold.mouse;
  const manager = { fail: vi.fn(), activate: vi.fn() };
  const start = { absoluteX: 20, absoluteY: 125 };
  const otherGroup = pane.list.items.findIndex(
    (item) => item.serverId === pane.list.items[0].serverId && item.groupId !== pane.list.items[0].groupId
  );
  const dest = { absoluteX: 20, absoluteY: 125 + 50 * otherGroup };
  await change(() => {
    target(0).onTouchStart();
    hold.onBegin({ ...start, handlerTag: 1 });
    mouse.onBegin({ ...start, handlerTag: 2 });
    hold.onFinalize({ handlerTag: 1 }, false);
    mouse.onTouchesMove({ pointerType: 2, changedTouches: [dest] }, manager);
    expect(manager.activate).toHaveBeenCalledOnce();
    mouse.onStart(dest);
  });
  expect(overlay.show.mock.lastCall[0]).toMatchObject({ count: 1, problem: undefined });
  await change(() => mouse.onFinalize({ ...dest, handlerTag: 2 }, false));
  expect(pane.list.selectedItems).toEqual([]);
  expect(overlay.show.mock.lastCall[0]).toBeUndefined();
  expect(overlay.drop).not.toHaveBeenCalled();
  expect(overlay.reject).not.toHaveBeenCalled();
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
