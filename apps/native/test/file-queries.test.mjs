import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useServerQueries } from '../src/hooks/useServerQueries';
import { useGroupDestination } from '../src/hooks/useGroupDestination';
import { useUploadDestination } from '../src/hooks/useUploadDestination';
import { createQueryRoot } from './query-root.mjs';
import { useTrashSection } from '../src/hooks/useTrashSection';
import { useNoteActions } from '../src/hooks/useNoteActions';
import { useNoteList } from '../src/hooks/useNoteList';
import { useFileList } from '../src/hooks/useFileList';
import { getListState, mergeServerErrors } from '../src/utils/list-state';

vi.mock('@/lib/device-media-refresh', () => ({ observeServerMedia: vi.fn() }));

const servers = vi.hoisted(() => [
  { id: 'a', label: 'Home', client: { account: { id: 'user' }, trash: { page: vi.fn() } } },
  { id: 'b', label: 'Work', client: { account: { id: 'user' }, notes: { update: vi.fn(), remove: vi.fn() } } },
]);

const connections = { servers, filteredServers: servers, allServers: servers };
const closeModal = vi.hoisted(() => vi.fn());
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));

it('shows the first error per server with its original retry action', () => {
  const group = { serverId: 'a', refetch: vi.fn() };
  const file = { serverId: 'b', refetch: vi.fn() };
  const errors = mergeServerErrors([group], [file, { serverId: 'a' }], [{ serverId: 'b' }]);
  expect(errors).toEqual([group, file]);
});

function cachedClient(queries = { staleTime: Infinity }) {
  const client = new QueryClient({ defaultOptions: { queries } });
  onTestFinished(() => client.clear());
  return client;
}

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
  const client = cachedClient({ retry: false, retryOnMount: false });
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
  expect(queryFn).toHaveBeenCalledExactlyOnceWith(
    servers[0],
    1,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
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
});

it('merges Trash counts without requiring the same page count on each server', () => {
  const client = cachedClient();
  const groups = new Map(servers.map(({ id }) => [id, ['g']]));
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
});

it('keeps the first visible Trash photo in range after a grid resize', async () => {
  const { renderHook } = createQueryRoot();
  const groups = new Map([['a', ['g']]]);
  const page = servers[0].client.trash.page.mockResolvedValue({
    items: [],
    counts: [{ groupId: 'g', kind: 'photo', count: 60 }],
  });
  let section;
  const render = renderHook(({ size }) => {
    section = useTrashSection('photos', groups, true, size);
  });
  await render({ size: 14 });
  await act(async () => section.pagination.paginate(2));
  await render({ size: 8 });
  expect(page.mock.calls.map(([{ skip, take }]) => [skip, take])).toEqual([
    [0, 14],
    [28, 14],
    [24, 8],
  ]);
});

it('keeps pinned notes first across servers and reveals the extra row only on the next page', async () => {
  const { client, renderHook } = createQueryRoot();
  const groups = servers.map((server) => ({ id: 'g', serverId: server.id }));
  const notes = Array.from({ length: 41 }, (_, i) => ({
    id: String(i),
    serverId: 'a',
    pinned: false,
    createdAt: 1,
    updatedAt: 50 - i,
  }));
  const home = ['notes', 'a', 'user', ['g'], '', 'Home'];
  client.setQueryData([...home, 0], notes);
  client.setQueryData([...home, 1], notes.slice(40));
  client.setQueryData(['notes', 'b', 'user', ['g'], '', 'Work', 0], [{ ...notes[0], serverId: 'b', pinned: true }]);
  let result;
  await renderHook(() => {
    result = useNoteList(true, groups, '');
  })();
  expect(result.notes).toHaveLength(41);
  expect(result.notes[0]).toMatchObject({ serverId: 'b', id: '0' });
  expect(result.notes[1]).toMatchObject({ serverId: 'a', id: '0' });
  expect(result.notes.at(-1)).toMatchObject({ serverId: 'a', id: '39' });
  await act(async () => result.loadMore());
  expect(result.notes.at(-1)).toMatchObject({ serverId: 'a', id: '40' });
});

it('keeps task edits open and refreshes only the connected note lists and Trash on deletion', async () => {
  const { client, renderHook } = createQueryRoot();
  const { notes } = servers[1].client;
  const keys = [
    ['notes', 'a'],
    ['notes', 'b'],
    ['trash', 'b', 'notes'],
    ['trash', 'b', 'files'],
  ];
  for (const key of keys) client.setQueryData(key, []);
  const stale = () => keys.filter((key) => client.getQueryState(key).isInvalidated);
  let save;
  await renderHook(() => {
    save = useNoteActions().mutateAsync;
  })();
  const target = { serverId: 'b', id: 'one' };
  const data = { updatedAt: new Date(), content: '- [x] Done' };
  await act(() => save({ ...target, action: 'update', data, quiet: true }));
  expect(notes.update).toHaveBeenCalledWith(target.id, data);
  expect(closeModal).not.toHaveBeenCalled();
  expect(stale()).toEqual([['notes', 'b']]);
  client.setQueryData(['notes', 'b'], []);
  await act(() => save({ ...target, action: 'delete' }));
  expect(stale()).toEqual([
    ['notes', 'b'],
    ['trash', 'b', 'notes'],
  ]);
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
});

it.each(['read', 'edit'])('offers empty folder actions according to %s access', (access) => {
  const client = cachedClient();
  client.setQueryData(['groups', 'a'], [{ id: 'g', serverId: 'a', access }]);
  client.setQueryData(['groups', 'b'], []);
  client.setQueryData(['files', 'a', 'music', ['g'], 'user', { sort: 'name', order: 1 }, false, 0], []);
  const result = capture(client, () =>
    useFileList({ initial: { folder: { serverId: 'a', groupId: 'g', path: 'music' } } })
  );
  expect(result.canAdd).toBe(access === 'edit');
});

it('locks folder creation and uploads to the current source, even if its access changes', () => {
  const client = cachedClient({});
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
});

it('prefers writable personal groups for new folders and preserves the server and group of an existing note', () => {
  const client = cachedClient({});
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
});

it('preselects a hidden default for new items and uploads and keeps overrides local', async () => {
  const root = createQueryRoot();
  const { client } = root;
  onTestFinished(() => {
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
  const render = (key) => root.render(createElement(Probe, { key }));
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
