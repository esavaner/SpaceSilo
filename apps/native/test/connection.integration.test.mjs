import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { Platform } from 'react-native';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ClientStatus, ConnectionStatus, getConnectionStatus } from '../src/api/_client';
import { CoreApiClient } from '../src/api/core.client';
import { ServerProvider, useServerContext } from '../src/providers/ServerProvider';
import { requestHomeSetup } from '../src/lib/home';
import { createQueryRoot } from './query-root.mjs';
import { stubNativeModule } from './native-module.mjs';

const stored = vi.hoisted(() => new Map());
const storageControl = vi.hoisted(() => ({ failNextWrite: false }));

vi.mock('expo-file-system', () => ({
  File: class {},
  UploadType: { MULTIPART: 'multipart', BINARY_CONTENT: 'binary' },
}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('../src/utils/storage', () => ({
  storage: {
    getSync: (key) => stored.get(key) ?? null,
    get: async (key) => stored.get(key) ?? null,
    set: async (key, value) => {
      if (storageControl.failNextWrite) {
        storageControl.failNextWrite = false;
        throw new Error('Storage unavailable');
      }
      stored.set(key, value);
    },
    delete: async (key) => {
      stored.delete(key);
    },
  },
}));

const savedServers = () => JSON.parse(stored.get('servers') ?? '[]');
const refreshTokenStorageKey = (serverId) => `stowfinch-server-${serverId}-refresh-token`;
const savedRefreshToken = (serverId) => stored.get(refreshTokenStorageKey(serverId));
const home = { disabled: false, serverName: 'Home' };

function serverContext() {
  let context;
  function CaptureContext() {
    context = useServerContext();
    return null;
  }
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(ServerProvider, null, createElement(CaptureContext))
    )
  );
  if (!context) throw new Error('Server context was not provided');
  return context;
}

const input = {
  baseUrl: 'http://stowfinch.test',
  email: 'member@example.test',
  password: 'test-password',
};

const firstInput = { ...input, baseUrl: 'http://first.test' };
const secondInput = { ...input, baseUrl: 'http://second.test' };

async function signedInClient(email = input.email) {
  const client = new CoreApiClient(refreshOptions());
  await client.login({ email, password: input.password });
  return client;
}

function refreshOptions(refreshToken = 'refresh-0') {
  return {
    baseUrl: input.baseUrl,
    loadRefreshToken: async () => refreshToken,
    saveRefreshToken: vi.fn(async (token) => {
      refreshToken = token;
    }),
  };
}

const member = { id: 'member-id', email: input.email, role: 'user' };
const setupAuth = {
  server: home,
  user: { id: 'owner-id', email: 'owner@example.test', role: 'owner' },
  accessToken: 'setup-access',
  refreshToken: 'setup-refresh',
};
const loginResponse = (user, accessToken, refreshToken, server = home) =>
  Response.json({ user, accessToken, refreshToken, server });
const apiError = (status, message) => Response.json({ statusCode: status, message }, { status });

function stubFetch(handler) {
  const fetchMock = vi.fn(async (...args) => handler(...args));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubServer(routes = {}, user = member) {
  return stubFetch((url, options) => {
    const { pathname } = new URL(url);
    if (Object.hasOwn(routes, pathname)) return routes[pathname](options);
    if (pathname === '/api/auth/login') return loginResponse(user, 'access-token', 'refresh-token');
    if (pathname === '/api/server/state') return Response.json(home);
    if (pathname === `/api/users/${user.id}`) return Response.json(user);
    throw new Error(`Unexpected request: ${url}`);
  });
}

function stubTwoServers(override) {
  return stubFetch((url, options) => {
    const name = new URL(url).hostname.startsWith('first') ? 'first' : 'second';
    const user = { id: `${name}-id`, email: `${name}@example.test`, role: 'user' };
    const handled = override?.({ url, options, name, user });
    if (handled) return handled;
    if (url.endsWith('/auth/login')) return loginResponse(user, `${name}-access`, `${name}-refresh`);
    return Response.json(user);
  });
}

function stubWebLocks(onRequest = () => {}) {
  const locks = new Map();
  vi.stubGlobal('navigator', {
    locks: {
      request: (name, action) => {
        onRequest(name);
        const result = (locks.get(name) ?? Promise.resolve()).then(() => action());
        locks.set(
          name,
          result.catch(() => undefined)
        );
        return result;
      },
    },
  });
}

function stubReplacementServer(onRefresh) {
  let logins = 0;
  return stubServer({
    '/api/auth/login': () => loginResponse(member, `access-${++logins}`, `login-${logins}`),
    '/api/auth/refresh': async () => {
      await onRefresh?.();
      return loginResponse(member, 'refreshed-access', 'refreshed-token');
    },
  });
}

async function startRefresh() {
  const { promise: refreshStarted, resolve: notifyRefreshStarted } = Promise.withResolvers();
  const { promise: refreshReleased, resolve: releaseRefresh } = Promise.withResolvers();
  const fetchMock = stubReplacementServer(() => {
    notifyRefreshStarted();
    return refreshReleased;
  });
  const context = serverContext();
  const first = await context.loginAndSaveServer(input);
  const pendingRefresh = first.client.reconnect();
  await refreshStarted;
  return { context, first, pendingRefresh, releaseRefresh, fetchMock };
}

function stubRotatingServer() {
  let serverToken = 'refresh-0';
  const received = [];
  stubServer({
    '/api/auth/refresh': ({ body }) => {
      const { refreshToken } = JSON.parse(body);
      received.push(refreshToken);
      if (refreshToken !== serverToken) return apiError(401, 'api.authInvalidRefreshToken');
      serverToken = `refresh-${received.length}`;
      return loginResponse(member, `access-${received.length}`, serverToken);
    },
  });
  return received;
}

beforeEach(() => {
  onTestFinished(() => vi.unstubAllGlobals());
  Platform.OS = 'web';
  stored.clear();
  storageControl.failNextWrite = false;
});

describe('device default server', () => {
  async function mountConnections() {
    stubTwoServers(({ url, name, user }) => {
      if (url.endsWith('/auth/refresh')) return loginResponse(user, name + '-access', name + '-refresh');
      if (url.endsWith('/auth/logout')) return new Response(null, { status: 204 });
    });
    const { client, render } = createQueryRoot({ staleTime: 0 });
    let context;
    function Capture() {
      context = useServerContext();
      return null;
    }
    let key = 0;
    const restart = () => render(createElement(ServerProvider, { key: ++key }, createElement(Capture)));
    const login = (name) => context.loginAndSaveServer({ ...input, baseUrl: 'http://' + name + '.test' });
    await restart();
    await act(async () => {
      await login('first');
      await login('second');
    });
    const [first, second] = context.servers;
    return { current: () => context, first, second, restart, login, client };
  }

  it('restores a hidden default and only temporarily falls back while it is signed out', async () => {
    const { current, first, second, restart, login } = await mountConnections();
    expect(current().defaultServer.id).toBe(first.id);
    await act(async () => current().setServerVisible(second.id, false));
    await act(async () => current().setDefaultServer(second.id));
    expect(current().defaultServer.id).toBe(second.id);
    await restart();
    expect(current().defaultServer).toMatchObject({ id: second.id, hidden: true });
    expect(current().filteredServers.map((server) => server.id)).toEqual([first.id]);

    await act(async () => current().defaultServer.client.logout());
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination.id).toBe(first.id);
    expect(stored.get('defaultServerId')).toBe(second.id);
    await restart();
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination.id).toBe(first.id);
    await act(async () => login('second'));
    expect(current().defaultServer).toMatchObject({ id: second.id, hidden: true });
    expect(current().defaultDestination.id).toBe(second.id);
  });

  it('allows choosing a saved server even when every connection is signed out', async () => {
    const { current, first, second, restart, login } = await mountConnections();
    await act(async () => {
      await first.client.logout();
      await second.client.logout();
    });
    await act(async () => current().setDefaultServer(second.id));
    await restart();
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination).toBeUndefined();
    await act(async () => login('first'));
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination.id).toBe(first.id);
    await expect(current().setDefaultServer('unknown')).rejects.toThrow();
    expect(stored.get('defaultServerId')).toBe(second.id);
  });

  it('allows starring a disabled server without using it for writes until it is active', async () => {
    const { current, first, second } = await mountConnections();
    await act(async () => second.client.setServerDisabled(true));
    await act(async () => current().setDefaultServer(second.id));
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination.id).toBe(first.id);
    await act(async () => second.client.setServerDisabled(false));
    expect(current().defaultDestination.id).toBe(second.id);
  });

  it('keeps an offline server starred across a restart and uses it after reconnecting', async () => {
    const { current, first, second, restart } = await mountConnections();
    let offline = true;
    stubTwoServers(({ url, name, user }) => {
      if (!url.endsWith('/auth/refresh')) return;
      if (offline && name === 'second') throw new TypeError('Offline');
      return loginResponse(user, name + '-access', name + '-refresh');
    });
    await act(async () => second.client.reconnect());
    expect(second.client.status).toBe(ClientStatus.ERROR);
    await act(async () => current().setDefaultServer(second.id));
    await restart();
    expect(current().defaultServer.id).toBe(second.id);
    expect(current().defaultDestination.id).toBe(first.id);
    offline = false;
    await act(async () => current().defaultServer.client.reconnect());
    expect(current().defaultDestination.id).toBe(second.id);
  });

  it('keeps a dismissal through failed retries and shows subsequent outages again', async () => {
    const { current, first, second } = await mountConnections();
    const dismissed = () => Boolean(current().allServers.find((server) => server.id === second.id).dismissedError);
    let offline = true;
    stubTwoServers(({ url, name, user }) => {
      if (!url.endsWith('/auth/refresh')) return;
      if (offline) throw new TypeError('Offline');
      return loginResponse(user, name + '-access', name + '-refresh');
    });
    await act(async () => second.client.reconnect());
    await act(async () => current().dismissServerError(second.id));
    await act(async () => second.client.reconnect());
    expect(dismissed()).toBe(true);
    expect(current().filteredServers.map((server) => server.id)).toEqual([first.id]);
    offline = false;
    await act(async () => second.client.reconnect());
    expect(dismissed()).toBeFalsy();
    await act(async () => second.client.setServerDisabled(true));
    expect(dismissed()).toBeFalsy();
    await act(async () => current().dismissServerError(second.id));
    expect(dismissed()).toBe(true);
    await act(async () => second.client.setServerDisabled(false));
    expect(dismissed()).toBeFalsy();
  });

  it('clears a dismissed request failure only after fetching that resource from that server again', async () => {
    const { current, first, second, client } = await mountConnections();
    const dismissed = () => Boolean(current().allServers.find((server) => server.id === second.id).dismissedError);
    const shelves = (server) => ['shelves', server.id];
    await act(async () => current().dismissServerError(second.id, 'shelves'));
    await act(async () => {
      client.setQueryData(shelves(second), []);
      await client.fetchQuery({ queryKey: ['notifications', second.id], queryFn: async () => [] });
      await client.fetchQuery({ queryKey: shelves(first), queryFn: async () => [] });
    });
    expect(dismissed()).toBe(true);
    await act(async () => client.fetchQuery({ queryKey: shelves(second), queryFn: async () => [] }));
    expect(dismissed()).toBeFalsy();
  });

  it('replaces a removed default and clears the preference after removing the last connection', async () => {
    const { current, first, second } = await mountConnections();
    await act(async () => current().setDefaultServer(second.id));
    await act(async () => current().removeServer(second.id));
    expect(current().defaultServer.id).toBe(first.id);
    expect(stored.get('defaultServerId')).toBe(first.id);
    await act(async () => current().removeServer(first.id));
    expect(current().defaultServer).toBeUndefined();
    expect(stored.has('defaultServerId')).toBe(false);
  });

  it('keeps the previous default if saving fails and allows another attempt', async () => {
    const { current, first, second } = await mountConnections();
    storageControl.failNextWrite = true;
    await expect(current().setDefaultServer(second.id)).rejects.toThrow('Storage unavailable');
    expect(current().defaultServer.id).toBe(first.id);
    expect(stored.get('defaultServerId')).toBe(first.id);
    await act(async () => current().setDefaultServer(second.id));
    expect(current().defaultServer.id).toBe(second.id);
  });
});

describe('server connections', () => {
  it('submits only setup fields from the shared onboarding form', async () => {
    const fetchMock = stubFetch(() => Response.json(setupAuth));
    const owner = { email: setupAuth.user.email, password: input.password, name: 'Owner' };
    await requestHomeSetup(input.baseUrl, { ...owner, serverName: ' Home ', serverUrl: '' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ ...owner, serverName: 'Home' });
  });

  it('marks a stable login error and does not persist disabled availability', async () => {
    stubServer({ '/api/auth/login': () => apiError(503, 'api.serverDisabled') });
    const client = new CoreApiClient(refreshOptions());

    await expect(client.login(input)).rejects.toMatchObject({
      status: 503,
      responseBody: { message: 'api.serverDisabled' },
    });
    expect(client.serverDisabled).toBe(true);
    expect(client.status).toBe(ClientStatus.ERROR);
    expect(getConnectionStatus(client.status, client.serverDisabled)).toBe(ConnectionStatus.DISABLED);
  });

  it('marks stable refresh errors and clears them after a successful non-owner refresh', async () => {
    let available = false;
    stubServer({
      '/api/auth/refresh': () =>
        available ? loginResponse(member, 'new-access', 'new-refresh') : apiError(503, 'api.serverDisabled'),
    });
    const client = new CoreApiClient(refreshOptions('old-refresh'));

    expect(await client.reconnect()).toBe(false);
    expect(client.serverDisabled).toBe(true);
    expect(client.status).toBe(ClientStatus.ERROR);

    available = true;
    expect(await client.reconnect()).toBe(true);
    expect(client.serverDisabled).toBe(false);
    expect(client.status).toBe(ClientStatus.LOGGED_IN);
  });

  it('marks stable API errors and clears on an authoritative enabled state', async () => {
    stubServer({ '/api/shelves': () => apiError(503, 'api.serverDisabled') });
    const client = await signedInClient();
    await expect(client.shelves.findAll()).rejects.toMatchObject({
      status: 503,
      responseBody: { message: 'api.serverDisabled' },
    });
    expect(client.serverDisabled).toBe(true);
    expect(getConnectionStatus(client.status, client.serverDisabled)).toBe(ConnectionStatus.DISABLED);

    await expect(client.serverState.get()).resolves.toEqual({ disabled: false, serverName: 'Home' });
    expect(client.serverDisabled).toBe(false);
    expect(getConnectionStatus(client.status, client.serverDisabled)).toBe(ConnectionStatus.ONLINE);
  });

  it('reads and updates authoritative owner state without saving it', async () => {
    let state = { ...home, disabled: true };
    stubServer({
      '/api/auth/login': () => Response.json({ ...setupAuth, server: state }),
      '/api/server/state': (options) => {
        if (options.method === 'PATCH') state = { ...state, disabled: JSON.parse(options.body).disabled };
        return Response.json(state);
      },
    });
    const client = await signedInClient(setupAuth.user.email);

    expect(client.serverDisabled).toBe(true);
    await expect(client.serverState.get()).resolves.toEqual({ disabled: true, serverName: 'Home' });
    for (const disabled of [false, true, false]) {
      await expect(client.serverState.update({ disabled })).resolves.toEqual({ disabled, serverName: 'Home' });
      expect(client.serverDisabled).toBe(disabled);
    }
  });

  it('applies general and Gallery settings in one request without changing availability', async () => {
    const initial = {
      serverName: 'Home',
      maxUploadSize: 10737418240,
      previewsEnabled: true,
      thumbnailMaxSize: 300,
      previewMaxSize: 1920,
    };
    const fetchMock = stubServer({
      '/api/auth/login': () => Response.json({ ...setupAuth, server: { ...home, disabled: true } }),
      '/api/settings': (options) => Response.json(options.method === 'PATCH' ? JSON.parse(options.body) : initial),
    });
    const client = await signedInClient(setupAuth.user.email);
    await expect(client.settings.get()).resolves.toEqual(initial);
    expect(client.serverDisabled).toBe(true);
    fetchMock.mockClear();
    const changes = {
      serverName: 'Family',
      maxUploadSize: 1048576,
      previewsEnabled: false,
      thumbnailMaxSize: 250,
      previewMaxSize: 1600,
    };
    await expect(client.settings.update(changes)).resolves.toEqual(changes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(`${input.baseUrl}/api/settings`);
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(options.body)).toEqual(changes);
    expect(client.serverDisabled).toBe(true);
    expect(client.serverName).toBe('Family');
  });

  it('rejects malformed authoritative server state responses', async () => {
    stubServer({ '/api/server/state': () => Response.json({ enabled: false }) });
    const client = new CoreApiClient({
      baseUrl: input.baseUrl,
      saveRefreshToken: vi.fn(),
    });

    await expect(client.serverState.get()).rejects.toThrow('Invalid server state response');
    expect(client.serverDisabled).toBe(false);
  });

  it('adopts a setup auth response without logging in again', async () => {
    const fetchMock = stubServer();

    const connection = await serverContext().adoptHomeAuthResponse(setupAuth, input.baseUrl);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(connection.client.status).toBe(ClientStatus.LOGGED_IN);
    expect(connection.client.account).toEqual(setupAuth.user);
    expect(savedServers()).toEqual([expect.objectContaining({ baseUrl: input.baseUrl, label: 'Home' })]);
    expect(savedServers()[0]).not.toHaveProperty('refreshToken');
    expect(savedRefreshToken(connection.id)).toBe(setupAuth.refreshToken);
  });

  it('updates the existing home-origin connection without appending a duplicate', async () => {
    const existing = {
      id: 'home-id',
      type: 'core',
      baseUrl: 'http://stowfinch.test/old-path',
      label: 'Old label',
      hidden: false,
    };
    stored.set('servers', JSON.stringify([existing]));
    stubServer();

    const connection = await serverContext().adoptHomeAuthResponse(setupAuth, input.baseUrl);

    expect(connection.id).toBe(existing.id);
    expect(savedServers()).toHaveLength(1);
    expect(savedServers()[0]).toMatchObject({
      id: existing.id,
      baseUrl: 'http://stowfinch.test',
      label: 'Home',
    });
    expect(savedServers()[0]).not.toHaveProperty('refreshToken');
    expect(savedRefreshToken(existing.id)).toBe(setupAuth.refreshToken);
  });

  it('rejects duplicate stored identities before restoring a token to the wrong server', async () => {
    const server = { id: 'shared', type: 'core', label: 'Home', baseUrl: input.baseUrl, hidden: false };
    const saved = [server, { ...server, baseUrl: 'https://other.test' }];
    stored.set('servers', JSON.stringify(saved));
    stored.set(refreshTokenStorageKey(server.id), 'private');
    const fetch = stubServer();
    using log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await serverContext().retryRestore();
    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(savedServers()).toEqual(saved);
    expect(savedRefreshToken(server.id)).toBe('private');
  });

  it.each(['user', 'admin', 'owner'])('connects a %s without listing all users', async (role) => {
    const user = { ...member, role };
    const fetchMock = stubServer(
      {
        [`/api/users/${user.id}`]: (options) => {
          expect(options?.headers).toMatchObject({ Authorization: 'Bearer access-token' });
          expect(stored.has('servers')).toBe(false);
          return Response.json(user);
        },
        '/api/auth/refresh': () =>
          loginResponse(user, 'new-access-token', 'new-refresh-token', { ...home, serverName: 'Renamed Home' }),
      },
      user
    );

    const connection = await serverContext().loginAndSaveServer({ ...input, label: 'Local alias' });

    expect(connection.client.status).toBe(ClientStatus.LOGGED_IN);
    expect(connection.client.account).toMatchObject(user);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ email: input.email, password: input.password });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${input.baseUrl}/api/auth/login`,
      `${input.baseUrl}/api/users/${user.id}`,
    ]);
    const saved = savedServers();
    expect(saved).toEqual([expect.objectContaining({ id: connection.id, baseUrl: input.baseUrl, label: 'Home' })]);
    expect(saved[0]).not.toHaveProperty('password');
    expect(saved[0]).not.toHaveProperty('accessToken');
    expect(saved[0]).not.toHaveProperty('refreshToken');
    expect(savedRefreshToken(connection.id)).toBe('refresh-token');

    fetchMock.mockClear();
    expect(await connection.client.reconnect()).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(savedServers()[0].label).toBe('Renamed Home');
    expect(savedRefreshToken(connection.id)).toBe('new-refresh-token');
  });

  it('does not save a connection when credentials are invalid', async () => {
    stubServer({ '/api/auth/login': () => apiError(401, 'api.authInvalidCredentials') });

    await expect(serverContext().loginAndSaveServer(input)).rejects.toMatchObject({
      status: 401,
      responseBody: { message: 'api.authInvalidCredentials' },
    });
    expect(stored.has('servers')).toBe(false);
  });

  it('does not save a connection without a refresh token', async () => {
    stubServer({ '/api/auth/login': () => Response.json({ user: member, accessToken: 'access-token' }) });

    await expect(serverContext().loginAndSaveServer(input)).rejects.toThrow();
    expect(stored.has('servers')).toBe(false);
  });

  it('preserves an existing connection if verification fails', async () => {
    const existing = {
      id: 'existing-id',
      type: 'core',
      baseUrl: input.baseUrl,
      label: 'Home',
      hidden: false,
    };
    stored.set('servers', JSON.stringify([existing]));
    stored.set(refreshTokenStorageKey(existing.id), 'previous-token');
    stubServer({
      '/api/auth/login': () => loginResponse(member, 'access-token', 'replacement-token'),
      [`/api/users/${member.id}`]: () => apiError(503, 'Unavailable'),
    });

    await expect(serverContext().loginAndSaveServer(input)).rejects.toMatchObject({ status: 503 });
    expect(savedServers()).toEqual([existing]);
    expect(savedRefreshToken(existing.id)).toBe('previous-token');
  });

  it('shares one rotation across concurrent requests and restores the account', async () => {
    let oldRequests = 0;
    const { promise: bothRequestsStarted, resolve: releaseRefresh } = Promise.withResolvers();
    const fetchMock = stubServer({
      '/api/auth/refresh': async () => {
        await bothRequestsStarted;
        return loginResponse(member, 'new-access-token', 'new-refresh-token');
      },
      '/api/shelves': ({ headers }) => {
        if (headers.Authorization === 'Bearer access-token') {
          oldRequests += 1;
          if (oldRequests === 2) releaseRefresh();
          return apiError(401, 'api.commonUnauthorized');
        }
        return Response.json([{ id: 'shelf' }]);
      },
    });
    const connection = await serverContext().loginAndSaveServer(input);

    await expect(
      Promise.all([connection.client.shelves.findAll(), connection.client.shelves.findAll()])
    ).resolves.toEqual([[{ id: 'shelf' }], [{ id: 'shelf' }]]);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(connection.client.account).toEqual(member);
    expect(savedRefreshToken(connection.id)).toBe('new-refresh-token');
  });

  it('preserves refresh tokens when multiple connections rotate at once', async () => {
    stubTwoServers(({ url, name, user }) => {
      if (url.endsWith('/auth/login')) return loginResponse(user, `${name}-access`, `${name}-old`);
      if (url.endsWith('/auth/refresh')) return loginResponse(user, `${name}-new-access`, `${name}-new`);
    });
    const context = serverContext();
    const [first, second] = await Promise.all([
      context.loginAndSaveServer(firstInput),
      context.loginAndSaveServer(secondInput),
    ]);

    await expect(Promise.all([first.client.reconnect(), second.client.reconnect()])).resolves.toEqual([true, true]);
    const saved = savedServers();
    expect(saved).toHaveLength(2);
    expect(savedRefreshToken(first.id)).toBe('first-new');
    expect(savedRefreshToken(second.id)).toBe('second-new');
  });

  it('does not let an old client overwrite a newly signed-in connection', async () => {
    vi.stubGlobal('navigator', {});
    const { context, first, pendingRefresh, releaseRefresh, fetchMock } = await startRefresh();
    const replacement = await context.loginAndSaveServer(input);
    releaseRefresh();
    await pendingRefresh;

    expect(replacement.id).toBe(first.id);
    expect(savedRefreshToken(first.id)).toBe('login-2');
    const refreshCalls = fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/refresh')).length;
    expect(await first.client.reconnect()).toBe(false);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(refreshCalls);
  });

  it('waits for a running refresh before replacing a connection', async () => {
    let sessionLockCount = 0;
    const { promise: replacementQueued, resolve: notifyReplacementQueued } = Promise.withResolvers();
    stubWebLocks((name) => {
      if (name.startsWith('stowfinch-session:') && ++sessionLockCount === 2) notifyReplacementQueued();
    });
    const { context, first, pendingRefresh, releaseRefresh } = await startRefresh();
    const pendingReplacement = context.loginAndSaveServer(input);
    await replacementQueued;
    releaseRefresh();
    const [, replacement] = await Promise.all([pendingRefresh, pendingReplacement]);

    expect(replacement.id).toBe(first.id);
    expect(savedRefreshToken(first.id)).toBe('login-2');
  });

  it('keeps the existing client active when saving a replacement fails', async () => {
    stubReplacementServer();
    const context = serverContext();
    const first = await context.loginAndSaveServer(input);
    storageControl.failNextWrite = true;

    await expect(context.loginAndSaveServer(input)).rejects.toThrow('Storage unavailable');
    expect(await first.client.reconnect()).toBe(true);
    expect(savedRefreshToken(first.id)).toBe('refreshed-token');
  });

  it('times out a stalled session restore and retries with the saved credentials', async () => {
    vi.useFakeTimers();
    try {
      let available = false;
      stubServer({
        '/api/auth/refresh': ({ signal }) =>
          available
            ? loginResponse(member, 'access', 'new-refresh')
            : new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('offline')))),
      });
      const client = new CoreApiClient(refreshOptions('saved'));
      const pending = client.reconnect();
      await vi.advanceTimersByTimeAsync(15000);
      expect(await pending).toBe(false);
      expect(client.status).toBe(ClientStatus.ERROR);
      available = true;
      expect(await client.reconnect()).toBe(true);
      expect(client.status).toBe(ClientStatus.LOGGED_IN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a refresh token after a temporary server failure and can retry', async () => {
    let available = false;
    stubServer({
      '/api/auth/refresh': () =>
        available ? loginResponse(member, 'new-access', 'new-refresh') : apiError(503, 'api.commonInternalServerError'),
      '/api/shelves': () => apiError(401, 'api.commonUnauthorized'),
    });
    const connection = await serverContext().loginAndSaveServer(input);

    await expect(connection.client.shelves.findAll()).rejects.toMatchObject({ status: 503 });
    expect(connection.client.status).toBe(ClientStatus.ERROR);
    expect(savedRefreshToken(connection.id)).toBe('refresh-token');
    available = true;
    expect(await connection.client.reconnect()).toBe(true);
    expect(connection.client.account).toEqual(member);
    expect(savedRefreshToken(connection.id)).toBe('new-refresh');
  });

  it('clears only a revoked connection and allows signing in again', async () => {
    stubTwoServers(({ url }) => {
      if (url.endsWith('/auth/refresh') || url.endsWith('/shelves')) {
        return apiError(401, 'api.authInvalidRefreshToken');
      }
    });
    const context = serverContext();
    const first = await context.loginAndSaveServer(firstInput);
    const second = await context.loginAndSaveServer(secondInput);

    await expect(first.client.shelves.findAll()).rejects.toMatchObject({ status: 401 });
    expect(first.client.status).toBe(ClientStatus.LOGGED_OUT);
    expect(savedRefreshToken(first.id)).toBeUndefined();
    expect(savedRefreshToken(second.id)).toBe('second-refresh');

    const restored = await context.loginAndSaveServer(firstInput);
    expect(restored.id).toBe(first.id);
    expect(savedServers()).toHaveLength(2);
    expect(savedRefreshToken(first.id)).toBe('first-refresh');
  });

  it('refreshes an expired access token before logging out', async () => {
    let logoutAttempts = 0;
    stubServer({
      '/api/auth/login': () => loginResponse(member, 'expired-access', 'refresh-token'),
      '/api/auth/refresh': () => loginResponse(member, 'new-access', 'new-refresh'),
      '/api/auth/logout': ({ headers }) => {
        logoutAttempts += 1;
        if (headers.Authorization === 'Bearer expired-access') {
          return apiError(401, 'api.commonUnauthorized');
        }
        expect(headers.Authorization).toBe('Bearer new-access');
        return new Response(null, { status: 204 });
      },
    });
    const connection = await serverContext().loginAndSaveServer(input);

    await connection.client.logout();
    expect(logoutAttempts).toBe(2);
    expect(connection.client.status).toBe(ClientStatus.LOGGED_OUT);
    expect(savedRefreshToken(connection.id)).toBeUndefined();
  });

  it('rejects malformed refresh responses instead of marking the connection active', async () => {
    stubServer({ '/api/auth/refresh': () => Response.json({ accessToken: 'access', refreshToken: 'refresh' }) });
    const client = new CoreApiClient(refreshOptions('previous-refresh'));

    expect(await client.reconnect()).toBe(false);
    expect(client.status).toBe(ClientStatus.ERROR);
    expect(client.loginError?.message).toBe('Invalid refresh response');
  });

  it('saves a rotated token before retrying after a storage failure', async () => {
    const received = stubRotatingServer();
    const options = refreshOptions();
    options.saveRefreshToken.mockRejectedValueOnce(new Error('Storage unavailable'));
    const client = new CoreApiClient(options);

    expect(await client.reconnect()).toBe(false);
    expect(client.status).toBe(ClientStatus.ERROR);
    expect(await options.loadRefreshToken()).toBe('refresh-0');
    expect(await client.reconnect()).toBe(true);
    expect(received).toEqual(['refresh-0', 'refresh-1']);
    expect(await options.loadRefreshToken()).toBe('refresh-2');
  });

  it('can revoke a rotated session even when saving the token failed', async () => {
    const fetchMock = stubServer({
      '/api/auth/refresh': () => loginResponse(member, 'new-access', 'new-refresh'),
      '/api/auth/logout': () => new Response(null, { status: 204 }),
    });
    const options = refreshOptions('previous-refresh');
    const save = options.saveRefreshToken.getMockImplementation();
    options.saveRefreshToken.mockImplementation(async (token) => {
      if (token) throw new Error('Storage unavailable');
      await save(token);
    });
    const client = new CoreApiClient(options);

    expect(await client.reconnect()).toBe(false);
    await client.logout();
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/auth/refresh',
      '/api/auth/logout',
    ]);
    expect(await options.loadRefreshToken()).toBeUndefined();
    expect(client.status).toBe(ClientStatus.LOGGED_OUT);
  });

  it('revokes only the chosen connection and keeps its token if logout fails', async () => {
    let logoutStatus = 503;
    stubTwoServers(({ url, options }) => {
      if (url.endsWith('/auth/logout')) {
        expect(options.headers.Authorization).toBe('Bearer first-access');
        return logoutStatus === 204
          ? new Response(null, { status: 204 })
          : apiError(503, 'api.commonInternalServerError');
      }
      if (url.endsWith('/auth/sessions/session-id')) return new Response(null, { status: 204 });
      if (url.endsWith('/auth/sessions')) return Response.json([{ id: 'session-id', isCurrent: false }]);
    });
    const context = serverContext();
    const first = await context.loginAndSaveServer(firstInput);
    const second = await context.loginAndSaveServer(secondInput);

    await expect(first.client.logout()).rejects.toMatchObject({ status: 503 });
    expect(savedRefreshToken(first.id)).toBe('first-refresh');
    logoutStatus = 204;
    await first.client.logout();
    expect(first.client.status).toBe(ClientStatus.LOGGED_OUT);
    expect(first.client.account).toBeUndefined();
    expect(savedRefreshToken(first.id)).toBeUndefined();
    expect(savedRefreshToken(second.id)).toBe('second-refresh');
    await expect(second.client.auth.listSessions()).resolves.toEqual([{ id: 'session-id', isCurrent: false }]);
    await expect(second.client.auth.revokeSession('session-id')).resolves.toBeUndefined();
  });

  it('serializes refreshes across browser tabs and reads the latest stored token', async () => {
    stubWebLocks();
    const received = stubRotatingServer();
    const options = { ...refreshOptions(), getRefreshLockKey: () => 'same-connection' };
    const first = new CoreApiClient(options);
    const second = new CoreApiClient(options);

    await expect(Promise.all([first.reconnect(), second.reconnect()])).resolves.toEqual([true, true]);
    expect(received).toEqual(['refresh-0', 'refresh-1']);
    expect(await options.loadRefreshToken()).toBe('refresh-2');
  });
});

it('never replays a pending device upload under a different account after reconnect', async () => {
  const start = vi.fn(() => apiError(401, 'expired'));
  stubServer({
    '/api/gallery/device-media/upload': start,
    '/api/auth/refresh': () => loginResponse({ ...member, id: 'other' }, 'other-access', 'other-refresh'),
  });
  const client = await signedInClient();
  await expect(client.gallery.startDeviceMediaUpload({})).rejects.toMatchObject({ status: 401 });
  expect(client.account.id).toBe('other');
  expect(start).toHaveBeenCalledOnce();
});

it('keeps IDs in one URL segment across resource and membership requests', async () => {
  const id = 'Family#2';
  const path = '/api/shelves/Family%232';
  const respond = () => Response.json({ id });
  stubServer({
    [path]: respond,
    [path + '/add_members']: respond,
    [path + '/update_member']: respond,
    [path + '/remove_member']: respond,
    '/api/users/Family%232': respond,
    '/api/notes/Family%232/trash': respond,
    '/api/gallery/album/Family%232/photos': respond,
  });
  const client = await signedInClient();
  const member = { userId: 'friend', access: 'read' };
  await client.shelves.findOne(id);
  await client.shelves.update(id, { name: 'Family' });
  await client.shelves.addMembers(id, { members: [member] });
  await client.shelves.updateMember(id, { ...member, access: 'edit' });
  await client.shelves.removeMember(id, { userId: member.userId });
  await client.shelves.remove(id);
  await client.users.findOne(id);
  await client.notes.findTrashed(id);
  await client.album.addPhotos(id, { photoIds: ['photo'] });
  expect(client.photo.fileUrl(id, undefined, 'a/b')).toBe(
    'http://stowfinch.test/api/gallery/photo/Family%232/components/a%2Fb/file'
  );
  expect(client.photo.previewUrl(id, 0, 'a+b')).toBe(
    'http://stowfinch.test/api/gallery/photo/Family%232/preview?v=0&viewerToken=a%2Bb'
  );
});

it('streams the authenticated original photo through native fetch', async () => {
  Platform.OS = 'android';
  const response = new Response('original');
  const fetch = vi.fn(async () => response);
  onTestFinished(stubNativeModule('expo/fetch', { fetch }));
  stubServer();
  const client = await signedInClient();
  expect(await client.photo.download('photo')).toBe(response);
  expect(response.bodyUsed).toBe(false);
  expect(fetch).toHaveBeenCalledWith('http://stowfinch.test/api/gallery/photo/photo/file', {
    headers: { Authorization: 'Bearer access-token' },
  });
});

it('sends the renamed RAW filename alongside the original Expo file on native', async () => {
  Platform.OS = 'android';
  stubServer();
  const client = await signedInClient();
  const { File } = await import('expo-file-system');
  const file = new File();
  file.name = 'A.RAF';
  file.createUploadTask = vi.fn(() => ({
    uploadAsync: async () => ({ status: 201, body: '{"id":"photo"}' }),
    release: vi.fn(),
  }));
  await client.photo.uploadFile('shelf', file, 'A (2).RAF');
  expect(file.createUploadTask.mock.lastCall[1].parameters).toEqual({ shelfId: 'shelf', name: 'A (2).RAF' });
});

it('ties automatic native chunks to the current process and preserves manual background uploads', async () => {
  stubServer();
  const client = await signedInClient();
  const release = vi.fn();
  const file = {
    createUploadTask: vi.fn(() => ({
      uploadAsync: async () => ({ status: 200, body: JSON.stringify({ bytesReceived: 6 }) }),
      release,
    })),
  };
  for (const automatic of [true, false]) {
    const signal = new AbortController().signal;
    await expect(
      client.gallery.uploadDeviceMediaChunk('session', 'main', 3, file, { automatic, signal })
    ).resolves.toEqual({ bytesReceived: 6 });
    expect(file.createUploadTask.mock.calls.at(-1)[1]).toMatchObject({
      signal,
      sessionType: automatic ? 'foreground' : 'background',
      parameters: { offset: '3' },
    });
    await client.gallery.uploadDeviceMediaChunk('session', 'main', 0, file, { automatic, signal, direct: true });
    const [url, options] = file.createUploadTask.mock.calls.at(-1);
    expect(url).toMatch(/\/api\/gallery\/device-media\/upload\/session\/components\/main$/);
    expect(options).toMatchObject({
      signal,
      sessionType: automatic ? 'foreground' : 'background',
      uploadType: 'binary',
      headers: { Authorization: expect.any(String), 'Content-Type': 'application/octet-stream' },
    });
    expect(options).not.toHaveProperty('parameters');
  }
  expect(release).toHaveBeenCalledTimes(4);
});

it.each(['android', 'web'])('opens a trashed file with a single metadata request on %s', async (os) => {
  Platform.OS = os;
  const file = { name: 'clip 1.mp4', size: 300 };
  const fetch = stubServer({
    '/api/files': () => Response.json(file),
    '/api/files/viewer-token': () => Response.json({ ...file, token: 'viewer' }),
  });
  const client = await signedInClient();
  fetch.mockClear();
  const dto = { shelfId: 'home', fileUri: 'folder/clip 1.mp4', trashId: 'old' };
  const result = await client.files.viewer(dto, new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0];
  if (os === 'web') {
    expect(result).toEqual({ ...file, token: 'viewer' });
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual(dto);
  } else {
    expect(result).toEqual(file);
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual(dto);
  }
});

it('sends the chosen multipart fields on web and detaches the cancel handler even if send throws', async () => {
  stubServer();
  const client = await signedInClient();
  const file = new File(['image'], 'photo.jpg');
  const abort = vi.fn();
  const send = vi.fn(function (data) {
    expect(data.get('file').name).toBe(file.name);
    data.delete('file');
    this.responseText = JSON.stringify({ path: this.path, fields: Object.fromEntries(data) });
    this.onload();
  });
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      status = 201;
      upload = {};
      abort = abort;
      send = send;
      setRequestHeader() {}
      open(method, url) {
        this.path = new URL(url).pathname;
      }
    }
  );
  const dto = { name: file.name, shelfId: 'shelf', newPath: 'images', conflict: 'rename' };
  await expect(client.files.createFile(dto, file)).resolves.toEqual({ path: '/api/files', fields: dto });
  await expect(client.photo.uploadFile('shelf', file, file.name)).resolves.toEqual({
    path: '/api/gallery/photo',
    fields: { shelfId: 'shelf' },
  });
  const controller = new AbortController();
  send.mockImplementationOnce(() => {
    throw new Error('Failed to send');
  });
  const upload = () => client.files.createFile(dto, file, { signal: controller.signal });
  await expect(upload()).rejects.toThrow('Failed to send');
  controller.abort();
  expect(abort).not.toHaveBeenCalled();
  await expect(upload()).rejects.toMatchObject({ name: 'AbortError' });
  expect(send).toHaveBeenCalledTimes(3);
});
