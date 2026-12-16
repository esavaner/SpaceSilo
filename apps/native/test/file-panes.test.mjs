import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createContext, createElement, useContext, useEffect, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

async function setup(os = 'android') {
  vi.resetModules();
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const root = createTestRoot(() => {
    client.clear();
    vi.useRealTimers();
  });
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
  vi.doMock('@/components/FileList', () => ({
    FileList: ({ list }) => {
      useContext(context).list = list;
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
