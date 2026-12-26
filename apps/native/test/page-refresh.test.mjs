import { onlineManager, QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ClientStatus } from '../src/api/_client';
import { useFileStorage } from '../src/hooks/useFileStorage';
import { refreshPage } from '../src/lib/page-refresh';
import { createTestRoot } from './react-root.mjs';

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const unsubscribes = [];
afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  client.clear();
});

function server(id, hidden = false) {
  return {
    id,
    label: id,
    hidden,
    client: {
      status: ClientStatus.LOGGED_IN,
      serverState: { get: vi.fn(async () => ({ disabled: false, serverName: id })) },
      reconnect: vi.fn(async () => true),
    },
  };
}

function observe(queryKey, enabled = true) {
  const queryFn = vi.fn(async () => []);
  const observer = new QueryObserver(client, { queryKey, queryFn, enabled, initialData: [] });
  unsubscribes.push(observer.subscribe(() => {}));
  return queryFn;
}

it('refreshes visible Gallery pages, server state, shelves and search without touching other features', async () => {
  const home = server('home');
  const hidden = server('hidden', true);
  const refreshDeviceMedia = vi.fn(async () => {});
  const shelves = observe(['shelves', 'home']);
  const search = observe(['album-search', 'home', 'holiday']);
  const pages = [0, 1].map((page) => observe(['gallery', 'home', 'user', {}, page]));
  const untouched = [
    observe(['files', 'home', '', ['shelf']]),
    observe(['notes', 'home']),
    observe(['shelves', 'home', 'detail', 'shelf']),
    observe(['trash', 'home', 'photos', 0]),
    observe(['gallery', 'hidden', 'user', {}, 0]),
    observe(['gallery', 'home', 'user', { parentAlbumId: 'old' }, 0], false),
    observe(['server-gallery-stats', 'home']),
  ];
  await refreshPage(client, [home, hidden], { page: 'gallery', refreshDeviceMedia }, vi.fn());
  for (const load of [home.client.serverState.get, shelves, search, ...pages, refreshDeviceMedia]) {
    expect(load).toHaveBeenCalledTimes(1);
  }
  for (const load of [...untouched, hidden.client.serverState.get]) expect(load).not.toHaveBeenCalled();
});

it('refreshes only the requesting Files pane and its server', async () => {
  const a = server('a');
  const b = server('b');
  const refetch = vi.fn(async () => {});
  const otherFolder = observe(['files', 'a', 'music', ['other']]);
  const otherSearch = observe(['file-search', 'a', 'tune', ['other']]);
  await refreshPage(client, [a, b], { page: 'files', serverId: 'a', refetch }, vi.fn());
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(a.client.serverState.get).toHaveBeenCalledTimes(1);
  for (const load of [b.client.serverState.get, otherFolder, otherSearch]) expect(load).not.toHaveBeenCalled();
});

it.each([
  [{ page: 'trash' }, ['shelves', 'trashedPhotos', 'trashedFiles', 'trashedNotes']],
  [{ page: 'notes' }, ['shelves', 'notes']],
  [{ page: 'shelves' }, ['shelves', 'invites']],
  [{ page: 'shares' }, ['shares']],
  [{ page: 'notifications' }, ['notifications']],
  [{ page: 'shelf', serverId: 'a', shelfId: 'x' }, ['detail']],
  [{ page: 'sync', serverId: 'a' }, ['shelves']],
  [{ page: 'backups', serverIds: ['a'] }, ['backups']],
  [{ page: 'server', serverId: 'a' }, ['sessions', 'users']],
  [{ page: 'connections' }, []],
])('scopes $page refresh to its active data', async (target, expected) => {
  const a = server('a');
  const b = server('b', true);
  const requests = {
    shelves: observe(['shelves', 'a']),
    invites: observe(['shelfInvites', 'a']),
    shares: observe(['shares', 'a', 'user']),
    notifications: observe(['notifications', 'a', 'user']),
    hiddenNotifications: observe(['notifications', 'b', 'user']),
    detail: observe(['shelves', 'a', 'detail', 'x']),
    otherDetail: observe(['shelves', 'a', 'detail', 'y']),
    photos: observe(['gallery', 'a', 'user', {}, 0]),
    trashedPhotos: observe(['trash', 'a', 'photos', 0]),
    trashedFiles: observe(['trash', 'a', 'files', 1]),
    trashedNotes: observe(['trash', 'a', 'notes', 0]),
    notes: observe(['notes', 'a']),
    folder: observe(['files', 'a', 'music', ['x'], 'user', { sort: 'name', order: 1 }, false, 0]),
    nextPage: observe(['files', 'a', 'music', ['x'], 'user', { sort: 'name', order: 1 }, false, 1]),
    hiddenFolder: observe(['files', 'b', 'music', ['x'], 'user', { sort: 'name', order: 1 }, false, 0]),
    otherFolder: observe(['files', 'a', 'books', ['x']]),
    search: observe(['file-search', 'a', 'tune']),
    backups: observe(['backups', 'a']),
    sessions: observe(['sessions', 'a']),
    otherSessions: observe(['sessions', 'b']),
    users: observe(['users', 'a']),
    userSearch: observe(['users', 'a', 'name']),
  };
  await refreshPage(client, [a, b], target, vi.fn());
  expect(Object.keys(requests).filter((key) => requests[key].mock.calls.length)).toEqual(expected);
  expect(a.client.serverState.get).toHaveBeenCalledTimes(1);
  expect(b.client.serverState.get).toHaveBeenCalledTimes(target.page === 'connections' ? 1 : 0);
});

it('only measures Files on Calculate or Overview refresh, without a second cache read', async () => {
  const home = server('home');
  const storage = vi.fn(async () => ({ shelves: null }));
  const refreshStorage = vi.fn(async () => ({ shelves: [{ shelfId: 'mine' }] }));
  home.client.files = { storage, refreshStorage };
  const root = createTestRoot();
  let files;
  function Overview({ visible }) {
    files = useFileStorage(home, visible);
    return null;
  }
  const render = (visible) =>
    act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Overview, { visible })));
    });
  const target = { page: 'server', serverId: home.id };
  const queryKey = ['server-file-storage', home.id];
  await render(true);
  expect(storage).toHaveBeenCalledTimes(1);
  await render(false);
  await refreshPage(client, [home], target, vi.fn());
  await client.invalidateQueries({ queryKey });
  await render(true);
  expect(storage).toHaveBeenCalledTimes(2);
  expect(refreshStorage).not.toHaveBeenCalled();

  await act(async () => files.calculate());
  await render(true);
  expect(files.shelves).toEqual([{ shelfId: 'mine' }]);
  expect(refreshStorage).toHaveBeenCalledTimes(1);
  await act(async () => refreshPage(client, [home], { ...target, refreshFileStorage: files.calculate }, vi.fn()));
  expect(refreshStorage).toHaveBeenCalledTimes(2);
  expect(storage).toHaveBeenCalledTimes(2);
  await act(async () => {
    await client.invalidateQueries({ queryKey });
    // Let React Query deliver its batched update before the test root removes window.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(storage).toHaveBeenCalledTimes(3);
  expect(refreshStorage).toHaveBeenCalledTimes(2);
});

it('refreshes only the configured sync target even when it is hidden from merged views', async () => {
  const visible = server('visible');
  const hidden = server('hidden', true);
  const shelves = observe(['shelves', 'hidden']);
  await refreshPage(client, [visible, hidden], { page: 'sync', serverId: hidden.id }, vi.fn());
  expect(shelves).toHaveBeenCalledTimes(1);
  expect(hidden.client.serverState.get).toHaveBeenCalledTimes(1);
  expect(visible.client.serverState.get).not.toHaveBeenCalled();
});

it('skips visible servers outside the backup administrator list', async () => {
  const admin = server('admin');
  const member = server('member');
  const backups = observe(['backups', 'member']);
  await refreshPage(client, [admin, member], { page: 'backups', serverIds: [admin.id] }, vi.fn());
  expect(admin.client.serverState.get).toHaveBeenCalledTimes(1);
  expect(member.client.serverState.get).not.toHaveBeenCalled();
  expect(backups).not.toHaveBeenCalled();
});

it('checks a local server without waiting for the browser to come online', async () => {
  const home = server('home');
  onlineManager.setOnline(false);
  try {
    await refreshPage(client, [home], { page: 'connections' }, vi.fn());
    expect(home.client.serverState.get).toHaveBeenCalledTimes(1);
  } finally {
    onlineManager.setOnline(true);
  }
});

it('waits for slow servers, reports failures and retries only offline connections', async () => {
  const slow = server('slow');
  const failed = server('failed');
  const offline = server('offline');
  const signedOut = server('signedOut');
  const pending = Promise.withResolvers();
  slow.client.serverState.get.mockReturnValue(pending.promise);
  failed.client.serverState.get.mockRejectedValue(new Error('unavailable'));
  offline.client.status = ClientStatus.ERROR;
  signedOut.client.status = ClientStatus.LOGGED_OUT;
  const onError = vi.fn();
  const done = vi.fn();
  const refresh = refreshPage(client, [slow, failed, offline, signedOut], { page: 'connections' }, onError).then(done);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('failed'));
  expect(done).not.toHaveBeenCalled();
  pending.resolve({ disabled: false, serverName: 'slow' });
  await refresh;
  expect(offline.client.reconnect).toHaveBeenCalledTimes(1);
  expect(signedOut.client.reconnect).not.toHaveBeenCalled();
  expect(signedOut.client.serverState.get).not.toHaveBeenCalled();
  expect(slow.client.reconnect).not.toHaveBeenCalled();
});
