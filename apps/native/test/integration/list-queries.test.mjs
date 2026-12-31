import { NOTE_PAGE_SIZE } from '@repo/shared/common';
import { cachedClient } from '../fixtures/query-cache';
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useServerQueries } from '@/hooks/useServerQueries';
import { useShelfDestination } from '@/hooks/useShelfDestination';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import { capture, createQueryRoot } from '../fixtures/query-root.mjs';
import { advance } from '../fixtures/react-root.mjs';
import { useTrashSection } from '@/hooks/useTrashSection';
import { useNoteActions } from '@/hooks/useNoteActions';
import { useNoteList } from '@/hooks/useNoteList';
import { useFileList } from '@/hooks/useFileList';
import { getListState, mergeServerErrors } from '@/utils/list-state';

vi.mock('@/lib/device-media-refresh', () => ({ observeServerMedia: vi.fn() }));

const servers = vi.hoisted(() => [
  { id: 'a', label: 'Home', client: { account: { id: 'user' }, trash: { page: vi.fn() } } },
  { id: 'b', label: 'Work', client: { account: { id: 'user' }, notes: { update: vi.fn(), remove: vi.fn() } } },
]);

const connections = { servers, filteredServers: servers, allServers: servers };
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal: vi.fn() }) }));
vi.mock('react-i18next');
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));

it('shows the first error per server with its original retry action', () => {
  const shelf = { serverId: 'a', refetch: vi.fn() };
  const file = { serverId: 'b', refetch: vi.fn() };
  const errors = mergeServerErrors([shelf], [file, { serverId: 'a' }], [{ serverId: 'b' }]);
  expect(errors).toEqual([shelf, file]);
});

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

it('reuses merged files during selection and drops stale rows after a page refresh', async () => {
  const { client, renderHook } = createQueryRoot();
  client.setQueryData(['shelves', 'a'], [{ id: 'g', serverId: 'a', access: 'read' }]);
  client.setQueryData(['shelves', 'b'], []);
  const key = ['files', 'a', '', ['g'], 'user', { sort: 'name', order: 1 }, false, 0];
  const file = { name: 'song', uri: 'song', shelfId: 'g', serverId: 'a' };
  client.setQueryData(key, [file]);
  let list;
  const render = renderHook(() => {
    list = useFileList({});
  });
  await render();
  const original = list.items;
  await act(async () => list.select(['a:g:song']));
  expect(list.items).toBe(original);
  expect(list.selectedItems).toEqual([file]);
  client.setQueryData(key, []);
  await render();
  expect(list.items).toEqual([]);
  expect(list.selectedItems).toEqual([]);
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
  const { renderHook } = createQueryRoot({ fakeTimers: true });
  const shelves = new Map([['a', ['g']]]);
  const photos = Array.from({ length: 60 }, (_, id) => ({ id, deletedAt: 60 - id }));
  const page = servers[0].client.trash.page;
  onTestFinished(() => page.mockReset());
  page.mockImplementation(async ({ skip, take }) => ({
    items: photos.slice(skip, skip + take),
    counts: [{ shelfId: 'g', kind: 'photo', count: photos.length }],
  }));
  let section;
  const render = renderHook(({ size }) => {
    section = useTrashSection('photos', shelves, true, size);
  });
  await render({ size: 14 });
  await advance(0);
  await act(async () => section.pagination.paginate(2));
  await advance(0);
  expect(section.items[0].id).toBe(28);
  await render({ size: 8 });
  await advance(0);
  expect(section.items.map(({ id }) => id)).toEqual([24, 25, 26, 27, 28, 29, 30, 31]);
});

it('keeps pinned notes on their original server and shelf when paging across servers', async () => {
  const { client, renderHook } = createQueryRoot();
  const shelves = servers.map(({ id }) => ({ id: 'g', serverId: id, name: 'Group', access: 'edit' }));
  const note = { serverId: 'a', shelfId: 'g', pinned: false, createdAt: 1 };
  const notes = Array.from({ length: NOTE_PAGE_SIZE + 1 }, (_, id) => ({
    ...note,
    id: String(id),
    updatedAt: NOTE_PAGE_SIZE - id,
  }));
  const pinned = { ...notes[0], serverId: 'b', pinned: true };
  const home = ['notes', 'a', 'user', ['g'], '', 'Home'];
  client.setQueryData([...home, 0], notes);
  client.setQueryData([...home, 1], notes.slice(-1));
  client.setQueryData(['notes', 'b', 'user', ['g'], '', 'Work', 0], [pinned]);
  let result;
  await renderHook(() => {
    result = useNoteList(true, shelves, '');
  })();
  expect(result.notes).toEqual([pinned, ...notes.slice(0, -1)]);
  await act(async () => result.loadMore());
  expect(result.notes).toEqual([pinned, ...notes]);
  const personal = { ...shelves[1], id: 'personal', personal: true };
  const editor = capture(client, () =>
    useShelfDestination({ current: result.notes[0], shelves: [...shelves, personal] })
  );
  expect(editor.targetShelf).toEqual(shelves[1]);
  expect(editor.availableServers).toEqual([]);
});

it('refreshes note lists, storage and Trash only on the affected server', async () => {
  const client = cachedClient();
  const list = ['notes', 'b'];
  const storage = [...list, 'storage', 'user', 'user'];
  const trash = ['trash', 'b', 'notes'];
  const keys = [['notes', 'a'], ['notes', 'a', 'storage'], list, storage, trash, ['trash', 'b', 'files']];
  for (const key of keys) client.setQueryData(key, []);
  const stale = () => keys.filter((key) => client.getQueryState(key).isInvalidated);
  const { mutateAsync: save } = capture(client, useNoteActions);
  const target = { serverId: 'b', id: 'one' };
  const data = { updatedAt: new Date(), content: '- [x] Done' };
  await save({ ...target, action: 'update', data, quiet: true });
  expect(stale()).toEqual([list, storage]);
  for (const key of stale()) client.setQueryData(key, []);
  await save({ ...target, action: 'delete' });
  expect(stale()).toEqual([list, storage, trash]);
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

it('disables creation and uploads as an empty folder becomes read-only and then unavailable', () => {
  const client = cachedClient();
  const folder = { serverId: 'b', shelfId: 'target', path: 'music' };
  const list = () => capture(client, () => useFileList({ initial: { folder } }));
  const destination = () => capture(client, () => useUploadDestination({ folder, includeAlbums: false }));
  const target = { serverId: 'b', id: 'target', name: 'Target', access: 'edit' };
  const other = { serverId: 'b', id: 'other', name: 'Other', personal: true, access: 'owner' };
  client.setQueryData(['shelves', 'a'], [{ ...target, serverId: 'a' }]);
  client.setQueryData(['shelves', 'b'], [target, other]);
  client.setQueryData(['files', 'b', 'music', ['target'], 'user', { sort: 'name', order: 1 }, false, 0], []);
  expect(list()).toMatchObject({ listState: 'empty', canAdd: true });
  expect(destination()).toMatchObject({
    availableServers: [{ id: 'b' }],
    serverShelves: [target],
    targetShelf: target,
  });
  client.setQueryData(['shelves', 'b'], [{ ...target, access: 'read' }, other]);
  expect(list()).toMatchObject({ listState: 'empty', canAdd: false, unavailable: false });
  expect(destination().targetShelf).toBeNull();
  client.setQueryData(['shelves', 'b'], [other]);
  expect(destination().targetShelf).toBeNull();
  expect(list()).toMatchObject({ unavailable: true, canAdd: false, items: [] });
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
