import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useServerQueries } from '../src/hooks/useServerQueries';
import { useGroupDestination } from '../src/hooks/useGroupDestination';
import { useUploadDestination } from '../src/hooks/useUploadDestination';
import { createTestRoot } from './react-root.mjs';
import { useTrashSection } from '../src/hooks/useTrashSection';
import { useNoteList } from '../src/hooks/useNoteList';
import { useFileList } from '../src/hooks/useFileList';
import { getListState, mergeServerErrors } from '../src/utils/list-state';

vi.mock('@/lib/device-media-refresh', () => ({ observeServerMedia: vi.fn() }));

const servers = vi.hoisted(() => [
  { id: 'a', label: 'Home', client: { account: { id: 'user' }, trash: { page: vi.fn() } } },
  { id: 'b', label: 'Work', client: { account: { id: 'user' } } },
]);

const connections = { servers, filteredServers: servers };
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));

it('shows the first error per server with its original retry action', () => {
  const group = { serverId: 'a', refetch: vi.fn() };
  const file = { serverId: 'b', refetch: vi.fn() };
  const errors = mergeServerErrors([group], [file, { serverId: 'a' }], [{ serverId: 'b' }]);
  expect(errors).toEqual([group, file]);
});

const cachedClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });

function capture(client, useHook) {
  let result;
  function Probe() {
    result = useHook();
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
  return result;
}

it('retries only the failed page on the named server', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const queryFn = vi.fn(async () => [{ name: 'recovered' }]);
  const failed = ['files', 'a', 'music', 1];
  client.setQueryData(['files', 'a', 'music', 0], [{ name: 'first', serverId: 'a' }]);
  client.setQueryData(['files', 'b', 'music', 0], [{ name: 'other', serverId: 'b' }]);
  await client.prefetchQuery({
    queryKey: failed,
    queryFn: async () => {
      throw new Error('offline');
    },
  });
  const result = capture(client, () =>
    useServerQueries({
      resource: 'files',
      servers,
      params: () => ['music'],
      pageCount: (server) => (server.id === 'a' ? 2 : 1),
      queryFn,
    })
  );
  expect(result.errors.map((error) => error.label)).toEqual(['Home']);
  expect(result.data.map((item) => item.name)).toEqual(['first', 'other']);
  result.errors[0].refetch();
  await vi.waitFor(() => expect(client.getQueryData(failed)).toEqual([{ name: 'recovered', serverId: 'a' }]));
  expect(queryFn).toHaveBeenCalledExactlyOnceWith(servers[0], 1);
  client.clear();
});

it('keeps files from a fast server visible while another server is still loading', () => {
  const client = cachedClient();
  const folder = () => capture(client, () => useFileList({}));
  expect(folder().listState).toBe('loading');

  client.setQueryData(['groups', 'a'], [{ id: 'g', serverId: 'a', access: 'read' }]);
  const key = ['files', 'a', '', ['g'], 'user', { sort: 'name', order: 1 }, false, 0];
  const file = { name: 'song', uri: 'song', groupId: 'g', serverId: 'a' };
  client.setQueryData(key, [file]);
  expect(folder()).toMatchObject({ listState: 'refreshing', items: [file] });
  client.setQueryData(['groups', 'b'], []);
  expect(folder()).toMatchObject({ listState: 'ready', items: [file] });

  client.setQueryData(key, []);
  expect(folder().listState).toBe('empty');
  void client.invalidateQueries({ queryKey: key });
  expect(folder().listState).toBe('loading');
  client.clear();
});

it('queries only the writable source group when picking a destination', () => {
  const client = cachedClient();
  const folders = (writableGroupId) =>
    capture(client, () =>
      useFileList({ initial: { folder: { serverId: 'a', groupId: writableGroupId, path: '' } }, directoriesOnly: true })
    );
  client.setQueryData(
    ['groups', 'a'],
    [
      { serverId: 'a', id: 'g', access: 'edit' },
      { serverId: 'a', id: 'other', access: 'edit' },
      { serverId: 'a', id: 'read', access: 'read' },
    ]
  );
  const key = ['files', 'a', '', ['g'], 'user', { sort: 'name', order: 1 }, true, 0];
  const file = { name: 'work', uri: 'work', groupId: 'g', serverId: 'a', isDirectory: true };
  client.setQueryData(key, [file]);
  expect(folders('g').items).toEqual([file]);
  expect(folders('read').items).toEqual([]);
  expect(client.getQueriesData({ queryKey: ['files'] })).toEqual([[key, [file]]]);
  client.clear();
});

it('merges Trash counts without requiring the same page count on each server', () => {
  const client = cachedClient();
  const groups = servers.map((server) => ({ id: 'g', serverId: server.id }));
  const section = () => capture(client, () => useTrashSection('photos', groups, true, 14));
  for (const [serverId, count, kind, deletedAt] of [
    ['a', 1001, 'photo', 1],
    ['b', 1, 'album', 2],
  ]) {
    client.setQueryData(
      ['trash', serverId, 'photos', 'user', ['g'], 0, 14],
      [
        {
          serverId,
          items: [{ groupId: 'g', kind, id: 'same', deletedAt }],
          counts: [{ groupId: 'g', kind, count }],
        },
      ]
    );
  }
  expect(section()).toMatchObject({
    total: 1002,
    pagination: { currentPage: 0, perPage: 14, totalCount: 1001 },
    items: [
      { serverId: 'b', kind: 'album' },
      { serverId: 'a', kind: 'photo' },
    ],
  });
  const empty = capture(client, () => useTrashSection('files', [], true));
  expect(empty).toMatchObject({ total: 0, items: [], counts: [], pagination: { perPage: 10 } });
  client.clear();
});

it('requests two rows of Trash photos and separates pages by grid width', async () => {
  const client = cachedClient();
  const groups = [{ id: 'g', serverId: 'a' }];
  const page = servers[0].client.trash.page.mockImplementation(async ({ take }) => ({
    items: Array.from({ length: take }, (_, id) => ({ kind: 'photo', id, deletedAt: id })),
    counts: [{ groupId: 'g', kind: 'photo', count: 28 }],
  }));
  for (const columns of [7, 5]) {
    const section = () => capture(client, () => useTrashSection('photos', groups, true, columns * 2));
    expect(section().isLoading).toBe(true);
    await client
      .getQueryCache()
      .find({ queryKey: ['trash', 'a', 'photos'], exact: false, stale: true })
      .fetch();
    expect(page).toHaveBeenLastCalledWith({ section: 'photos', groupIds: ['g'], skip: 0, take: columns * 2 });
    expect(section().items).toHaveLength(columns * 2);
    expect(section().pagination).toMatchObject({ perPage: columns * 2, totalCount: 28 });
  }
  client.clear();
});

it('keeps pinned notes first across servers and hides the extra row used to detect another page', () => {
  const client = cachedClient();
  const groups = servers.map((server) => ({ id: 'g', serverId: server.id }));
  const notes = Array.from({ length: 41 }, (_, i) => ({
    id: String(i),
    serverId: 'a',
    pinned: false,
    createdAt: 1,
    updatedAt: 50 - i,
  }));
  client.setQueryData(['notes', 'a', 'user', ['g'], '', 'Home', 0], notes);
  client.setQueryData(['notes', 'b', 'user', ['g'], '', 'Work', 0], [{ ...notes[0], serverId: 'b', pinned: true }]);
  const result = capture(client, () => useNoteList(true, groups, ''));
  expect(result.notes).toHaveLength(41);
  expect(result.notes[0]).toMatchObject({ serverId: 'b', id: '0' });
  expect(result.notes[1]).toMatchObject({ serverId: 'a', id: '0' });
  expect(result.notes.at(-1)).toMatchObject({ serverId: 'a', id: '39' });
  expect(result.loadMore).toBeTypeOf('function');
  client.clear();
});

it('distinguishes loading another page from refreshing cached pages', () => {
  const client = cachedClient();
  const state = () => {
    const { sources, data, isFetching } = capture(client, () =>
      useServerQueries({ resource: 'files', servers: [servers[0]], pageCount: () => 2, queryFn: async () => [] })
    );
    return getListState(data.length, isFetching, sources[0].isLoadingMore);
  };
  client.setQueryData(['files', 'a', 0], [{ name: 'first' }]);
  expect(state()).toBe('loadingMore');
  client.setQueryData(['files', 'a', 1], [{ name: 'next' }]);
  void client.invalidateQueries({ queryKey: ['files'] });
  expect(state()).toBe('refreshing');
  client.clear();
});

it.each(['read', 'edit'])('offers empty folder actions according to %s access', (access) => {
  const client = cachedClient();
  client.setQueryData(['groups', 'a'], [{ id: 'g', serverId: 'a', access }]);
  client.setQueryData(['groups', 'b'], []);
  client.setQueryData(['files', 'a', 'music', ['g'], 'user', { sort: 'name', order: 1 }, false, 0], []);
  const result = capture(client, () =>
    useFileList({ initial: { folder: { serverId: 'a', groupId: 'g', path: 'music' } } })
  );
  expect(result.items).toEqual([]);
  expect(result.isLoading).toBe(false);
  expect(result.canAdd).toBe(access === 'edit');
  client.clear();
});

it('locks folder creation and uploads to the current source, even if its access changes', () => {
  const client = new QueryClient();
  const folder = { serverId: 'b', groupId: 'target', path: 'music' };
  const destination = () => capture(client, () => useUploadDestination({ folder, includeAlbums: false }));
  const target = { serverId: 'b', id: 'target', name: 'Target', access: 'edit' };
  const other = { serverId: 'b', id: 'other', name: 'Other', personal: true, access: 'owner' };
  client.setQueryData(['groups', 'a'], [{ ...target, serverId: 'a' }]);
  client.setQueryData(['groups', 'b'], [target, other]);
  expect(destination()).toMatchObject({ availableServers: [{ id: 'b' }], serverGroups: [target], targetGroup: target });
  client.setQueryData(['groups', 'b'], [{ ...target, access: 'read' }, other]);
  expect(destination().targetGroup).toBeNull();
  client.setQueryData(['groups', 'b'], [other]);
  expect(destination().targetGroup).toBeNull();
  expect(capture(client, () => useFileList({ initial: { folder } }))).toMatchObject({
    unavailable: true,
    canAdd: false,
    items: [],
  });
  client.clear();
});

it('prefers writable personal groups for new folders and preserves the server and group of an existing note', () => {
  const client = new QueryClient();
  const groups = [
    { serverId: 'a', id: 'public', name: 'A', access: 'edit' },
    { serverId: 'a', id: 'private', name: 'Z', personal: true, access: 'owner' },
    { serverId: 'b', id: 'other', name: 'B', access: 'edit' },
    { serverId: 'b', id: 'public', name: 'C', access: 'edit' },
  ];
  client.setQueryData(['groups', 'a'], groups.slice(0, 2));
  expect(capture(client, () => useGroupDestination()).targetGroup).toEqual(groups[1]);
  const current = { serverId: 'b', groupId: 'public' };
  const editor = capture(client, () => useGroupDestination({ current, groups }));
  expect(editor.targetGroup).toEqual(groups[3]);
  expect(editor.availableServers).toEqual([]);
  client.clear();
});

it('reuses the album picker cache for uploads only in the same account and group', () => {
  const client = cachedClient();
  const album = { id: 'holiday', groupId: 'personal', photoCount: 9, subalbumCount: 0 };
  client.setQueryData(['groups', 'a'], [{ serverId: 'a', id: 'personal', access: 'owner' }]);
  client.setQueryData(['albums', 'a', 'personal', 'other'], [{ ...album, id: 'unrelated' }]);
  const destination = () => capture(client, () => useUploadDestination({ includeAlbums: true, initialServerId: 'a' }));
  expect(destination().albums).toEqual([]);
  client.setQueryData(['albums', 'a', 'personal', 'user'], [album]);
  expect(destination().albums).toEqual([album]);
  client.clear();
});

it('preselects a hidden default for new items and uploads and keeps overrides local', async () => {
  const client = cachedClient();
  const root = createTestRoot(() => {
    client.clear();
    delete connections.defaultDestination;
    connections.servers = servers;
    connections.filteredServers = servers;
  });
  const [first, second] = servers;
  connections.defaultDestination = { ...second, hidden: true };
  connections.servers = [{ ...first, hidden: true }, connections.defaultDestination];
  connections.filteredServers = [];
  for (const server of servers) {
    client.setQueryData(['groups', server.id], [{ serverId: server.id, id: 'personal', access: 'owner' }]);
  }
  const files = capture(client, () => useFileList({}));
  expect(files.groups).toEqual([]);
  expect(files.canAdd).toBe(true);
  let group, upload, albumUpload;
  function Probe() {
    group = useGroupDestination();
    upload = useUploadDestination({ includeAlbums: false });
    albumUpload = useUploadDestination({ includeAlbums: false, initialServerId: first.id });
    return null;
  }
  const render = (key) =>
    act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Probe, { key }))));
  await render(1);
  expect(group.targetGroup.serverId).toBe(second.id);
  expect(upload.targetGroup.serverId).toBe(second.id);
  expect(albumUpload.targetGroup.serverId).toBe(first.id);
  await act(async () => {
    group.selectServer(first.id);
    upload.selectServer(first.id);
  });
  expect(group.targetGroup.serverId).toBe(first.id);
  expect(upload.targetGroup.serverId).toBe(first.id);
  await render(2);
  expect(group.targetGroup.serverId).toBe(second.id);
  expect(upload.targetGroup.serverId).toBe(second.id);
});
