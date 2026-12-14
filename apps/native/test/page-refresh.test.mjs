import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { ClientStatus } from '../src/api/_client';
import { refreshPage } from '../src/lib/page-refresh';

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

it('refreshes visible Gallery pages, server state, groups and search without touching other features', async () => {
  const home = server('home');
  const hidden = server('hidden', true);
  const refreshDeviceMedia = vi.fn(async () => {});
  const groups = observe(['groups', 'home']);
  const search = observe(['album-search', 'home', 'holiday']);
  const pages = [0, 1].map((page) => observe(['gallery', 'home', 'user', {}, page]));
  const untouched = [
    observe(['files', 'home', '', ['group']]),
    observe(['notes', 'home']),
    observe(['groups', 'home', 'detail', 'group']),
    observe(['gallery', 'home', 'user', { trash: true }, 0]),
    observe(['albums', 'home', 'trash']),
    observe(['gallery', 'hidden', 'user', {}, 0]),
    observe(['gallery', 'home', 'user', { parentAlbumId: 'old' }, 0], false),
    observe(['server-gallery-stats', 'home']),
  ];
  await refreshPage(client, [home, hidden], { page: 'gallery', refreshDeviceMedia }, vi.fn());
  for (const load of [home.client.serverState.get, groups, search, ...pages, refreshDeviceMedia]) {
    expect(load).toHaveBeenCalledTimes(1);
  }
  for (const load of [...untouched, hidden.client.serverState.get]) expect(load).not.toHaveBeenCalled();
});

it.each([
  [{ page: 'trash' }, ['groups', 'trashedPhotos', 'trashedAlbums']],
  [{ page: 'files', path: 'music' }, ['groups', 'folder', 'nextPage', 'search']],
  [{ page: 'notes' }, ['groups', 'notes']],
  [{ page: 'groups' }, ['groups', 'invites']],
  [{ page: 'group', serverId: 'a', groupId: 'x' }, ['detail']],
  [{ page: 'sync', serverId: 'a' }, ['groups']],
  [{ page: 'backups', serverIds: ['a'] }, ['backups']],
  [{ page: 'server', serverId: 'a' }, ['sessions', 'users']],
  [{ page: 'connections' }, []],
])('scopes $page refresh to its active data', async (target, expected) => {
  const a = server('a');
  const b = server('b', true);
  const requests = {
    groups: observe(['groups', 'a']),
    invites: observe(['groupInvites', 'a']),
    detail: observe(['groups', 'a', 'detail', 'x']),
    otherDetail: observe(['groups', 'a', 'detail', 'y']),
    photos: observe(['gallery', 'a', 'user', {}, 0]),
    trashedPhotos: observe(['gallery', 'a', 'user', { trash: true }, 0]),
    trashedAlbums: observe(['albums', 'a', 'trash']),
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

it('refreshes only the configured sync target even when it is hidden from merged views', async () => {
  const visible = server('visible');
  const hidden = server('hidden', true);
  const groups = observe(['groups', 'hidden']);
  await refreshPage(client, [visible, hidden], { page: 'sync', serverId: hidden.id }, vi.fn());
  expect(groups).toHaveBeenCalledTimes(1);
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
