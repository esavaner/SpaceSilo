import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useServerQueries } from '../src/hooks/useServerQueries';
import { useShelfDestination } from '../src/hooks/useShelfDestination';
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
vi.mock('react-i18next');
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));

it('shows the first error per server with its original retry action', () => {
  const shelf = { serverId: 'a', refetch: vi.fn() };
  const file = { serverId: 'b', refetch: vi.fn() };
  const errors = mergeServerErrors([shelf], [file, { serverId: 'a' }], [{ serverId: 'b' }]);
  expect(errors).toEqual([shelf, file]);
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

  client.setQueryData(['shelves', 'a'], [{ id: 'g', serverId: 'a', access: 'read' }]);
  const key = ['files', 'a', '', ['g'], 'user', { sort: 'name', order: 1 }, false, 0];
  const file = { name: 'song', uri: 'song', shelfId: 'g', serverId: 'a' };
  client.setQueryData(key, [file]);
  expect(folder()).toMatchObject({ listState: 'refreshing', items: [file] });
  client.setQueryData(['shelves', 'b'], []);
  expect(folder()).toMatchObject({ listState: 'ready', items: [file] });

  client.setQueryData(key, []);
  expect(folder().listState).toBe('empty');
  void client.invalidateQueries({ queryKey: key });
  expect(folder().listState).toBe('loading');
});

it('queries only the writable source shelf when picking a destination', () => {
  const client = cachedClient();
  const folders = (writableShelfId) =>
    capture(client, () =>
      useFileList({ initial: { folder: { serverId: 'a', shelfId: writableShelfId, path: '' } }, directoriesOnly: true })
    );
  client.setQueryData(
    ['shelves', 'a'],
    [
      { serverId: 'a', id: 'g', access: 'edit' },
      { serverId: 'a', id: 'other', access: 'edit' },
      { serverId: 'a', id: 'read', access: 'read' },
    ]
  );
  const key = ['files', 'a', '', ['g'], 'user', { sort: 'name', order: 1 }, true, 0];
  const file = { name: 'work', uri: 'work', shelfId: 'g', serverId: 'a', isDirectory: true };
  client.setQueryData(key, [file]);
  expect(folders('g').items).toEqual([file]);
  expect(folders('read').items).toEqual([]);
  expect(client.getQueriesData({ queryKey: ['files'] })).toEqual([[key, [file]]]);
});

it('merges Trash counts without requiring the same page count on each server', () => {
  const client = cachedClient();
  const shelves = new Map(servers.map(({ id }) => [id, ['g']]));
  const section = () => capture(client, () => useTrashSection('photos', shelves, true, 14));
  for (const [serverId, count, kind, deletedAt] of [
    ['a', 1001, 'photo', 1],
    ['b', 1, 'album', 2],
  ]) {
    client.setQueryData(
      ['trash', serverId, 'photos', 'user', ['g'], 0, 14],
      [
        {
          serverId,
          items: [{ shelfId: 'g', kind, id: 'same', deletedAt }],
          counts: [{ shelfId: 'g', kind, count }],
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
  const shelves = new Map([['a', ['g']]]);
  const page = servers[0].client.trash.page.mockResolvedValue({
    items: [],
    counts: [{ shelfId: 'g', kind: 'photo', count: 60 }],
  });
  let section;
  const render = renderHook(({ size }) => {
    section = useTrashSection('photos', shelves, true, size);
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
  const shelves = servers.map((server) => ({ id: 'g', serverId: server.id }));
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
    result = useNoteList(true, shelves, '');
  })();
  expect(result.notes).toHaveLength(41);
  expect(result.notes[0]).toMatchObject({ serverId: 'b', id: '0' });
  expect(result.notes[1]).toMatchObject({ serverId: 'a', id: '0' });
  expect(result.notes.at(-1)).toMatchObject({ serverId: 'a', id: '39' });
  await act(async () => result.loadMore());
  expect(result.notes.at(-1)).toMatchObject({ serverId: 'a', id: '40' });
});

it('keeps task edits open and refreshes note lists, storage and Trash on the affected server', async () => {
  const { client, renderHook } = createQueryRoot();
  const { notes } = servers[1].client;
  const storage = ['notes', 'b', 'storage', 'user', 'user'];
  const keys = [
    ['notes', 'a'],
    ['notes', 'a', 'storage', 'user', 'user'],
    ['notes', 'b'],
    storage,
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
  expect(stale()).toEqual([['notes', 'b'], storage]);
  for (const key of stale()) client.setQueryData(key, []);
  await act(() => save({ ...target, action: 'delete' }));
  expect(stale()).toEqual([['notes', 'b'], storage, ['trash', 'b', 'notes']]);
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
  client.setQueryData(['shelves', 'a'], [{ id: 'g', serverId: 'a', access }]);
  client.setQueryData(['shelves', 'b'], []);
  client.setQueryData(['files', 'a', 'music', ['g'], 'user', { sort: 'name', order: 1 }, false, 0], []);
  const result = capture(client, () =>
    useFileList({ initial: { folder: { serverId: 'a', shelfId: 'g', path: 'music' } } })
  );
  expect(result.canAdd).toBe(access === 'edit');
});

it('locks folder creation and uploads to the current source, even if its access changes', () => {
  const client = cachedClient({});
  const folder = { serverId: 'b', shelfId: 'target', path: 'music' };
  const destination = () => capture(client, () => useUploadDestination({ folder, includeAlbums: false }));
  const target = { serverId: 'b', id: 'target', name: 'Target', access: 'edit' };
  const other = { serverId: 'b', id: 'other', name: 'Other', personal: true, access: 'owner' };
  client.setQueryData(['shelves', 'a'], [{ ...target, serverId: 'a' }]);
  client.setQueryData(['shelves', 'b'], [target, other]);
  expect(destination()).toMatchObject({
    availableServers: [{ id: 'b' }],
    serverShelves: [target],
    targetShelf: target,
  });
  client.setQueryData(['shelves', 'b'], [{ ...target, access: 'read' }, other]);
  expect(destination().targetShelf).toBeNull();
  client.setQueryData(['shelves', 'b'], [other]);
  expect(destination().targetShelf).toBeNull();
  expect(capture(client, () => useFileList({ initial: { folder } }))).toMatchObject({
    unavailable: true,
    canAdd: false,
    items: [],
  });
});

it('prefers writable personal shelves for new folders and preserves the server and shelf of an existing note', () => {
  const client = cachedClient({});
  const shelves = [
    { serverId: 'a', id: 'public', name: 'A', access: 'edit' },
    { serverId: 'a', id: 'private', name: 'Z', personal: true, access: 'owner' },
    { serverId: 'b', id: 'other', name: 'B', access: 'edit' },
    { serverId: 'b', id: 'public', name: 'C', access: 'edit' },
  ];
  client.setQueryData(['shelves', 'a'], shelves.slice(0, 2));
  expect(capture(client, () => useShelfDestination()).targetShelf).toEqual(shelves[1]);
  const current = { serverId: 'b', shelfId: 'public' };
  const editor = capture(client, () => useShelfDestination({ current, shelves }));
  expect(editor.targetShelf).toEqual(shelves[3]);
  expect(editor.availableServers).toEqual([]);
});

it('reuses the album picker cache for uploads only in the same account and shelf', () => {
  const client = cachedClient();
  const album = { id: 'holiday', shelfId: 'personal', photoCount: 9, subalbumCount: 0 };
  client.setQueryData(['shelves', 'a'], [{ serverId: 'a', id: 'personal', access: 'owner' }]);
  client.setQueryData(['albums', 'a', 'personal', 'other'], [{ ...album, id: 'unrelated' }]);
  const destination = () => capture(client, () => useUploadDestination({ includeAlbums: true, initialServerId: 'a' }));
  expect(destination().albums).toEqual([]);
  client.setQueryData(['albums', 'a', 'personal', 'user'], [album]);
  expect(destination().albums).toEqual([album]);
});

it('preselects a hidden default for new items and uploads and keeps overrides local', async () => {
  const { client, renderHook } = createQueryRoot();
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
    client.setQueryData(['shelves', server.id], [{ serverId: server.id, id: 'personal', access: 'owner' }]);
  }
  const files = capture(client, () => useFileList({}));
  expect(files.shelves).toEqual([]);
  expect(files.canAdd).toBe(true);
  let shelf, upload, albumUpload;
  const render = renderHook(() => {
    shelf = useShelfDestination();
    upload = useUploadDestination({ includeAlbums: false });
    albumUpload = useUploadDestination({ includeAlbums: false, initialServerId: first.id });
  });
  await render({ key: 1 });
  expect(shelf.targetShelf.serverId).toBe(second.id);
  expect(upload.targetShelf.serverId).toBe(second.id);
  expect(albumUpload.targetShelf.serverId).toBe(first.id);
  await act(async () => {
    shelf.selectServer(first.id);
    upload.selectServer(first.id);
  });
  expect(shelf.targetShelf.serverId).toBe(first.id);
  expect(upload.targetShelf.serverId).toBe(first.id);
  await render({ key: 2 });
  expect(shelf.targetShelf.serverId).toBe(second.id);
  expect(upload.targetShelf.serverId).toBe(second.id);
});
