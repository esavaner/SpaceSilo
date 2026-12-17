import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { ClientStatus } from '../src/api/_client';
import { useFileSearch } from '../src/hooks/useFileSearch';
import { useAlbumSearch } from '../src/hooks/useAlbumSearch';
import { ServerErrors } from '../src/components/ServerErrors';

const context = { allServers: [], filteredServers: [] };
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const buttons = [];
const messages = [];
beforeEach(() => {
  buttons.length = 0;
  messages.length = 0;
  context.allServers = [];
  context.filteredServers = [];
});
vi.mock('expo-router', () => ({ useIsFocused: () => true }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => context }));
vi.mock('@/api/_client', () => vi.importActual('../src/api/_client'));
vi.mock('@/hooks/useReconnectServer', () => vi.importActual('../src/hooks/useReconnectServer'));
vi.mock('@/i18n/translate', () => vi.importActual('../src/i18n/translate'));
vi.mock('@repo/shared/native/toast', () => ({ toast }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, params) => (params?.server ? key + ' ' + params.server : key) }),
}));
vi.mock('styled-components/native', () => import('./styled.mjs'));
vi.mock('@repo/shared/native', () => ({
  theme: { spacing: {}, radius: {}, borderWeight: {}, colors: { error: {} } },
  useThemeColors: () => ({ text: {} }),
  Icon: { TriangleExclamationPoint: () => null, X: () => null },
  Text: ({ children }) => {
    messages.push(children);
    return null;
  },
  Button: (props) => {
    buttons.push(props);
    return null;
  },
}));

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createTestRoot(() => {
    client.clear();
    vi.useRealTimers();
  });
  return (child) => act(async () => root.render(createElement(QueryClientProvider, { client }, child)));
}

it.each([
  [
    'file',
    () =>
      useFileSearch(
        new Map([
          ['0', ['g']],
          ['1', ['g']],
        ])
      ),
  ],
  ['album', useAlbumSearch],
])('keeps other %s hits and retries only the current failed search', async (_, useSearch) => {
  vi.useFakeTimers();
  const first = vi.fn().mockResolvedValue([{ id: 'hit' }]);
  const second = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([{ id: 'more' }]);
  context.filteredServers = [first, second].map((search, index) => ({
    id: String(index),
    label: 'Server ' + index,
    client: { files: { search }, album: { search } },
  }));
  let search;
  function Probe() {
    search = useSearch();
    return null;
  }
  await mount()(createElement(Probe));
  await act(async () => search.setQuery(' music '));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(search.results).toMatchObject([{ serverId: '0', id: 'hit' }]);
  expect(search.errors).toMatchObject([{ serverId: '1', label: 'Server 1' }]);
  await act(async () => search.errors[0].refetch());
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  expect(search.results.map(({ id }) => id)).toEqual(['hit', 'more']);
  expect(search.errors).toEqual([]);

  second.mockRejectedValueOnce(new Error('offline'));
  await act(async () => search.setQuery('next'));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(search.errors).toHaveLength(1);
  await act(async () => search.setQuery('editing'));
  expect(search.errors).toEqual([]);
  expect(search.results).toEqual([]);
  await act(async () => search.clearSearch());
  expect(search.errors).toEqual([]);
});

it('reconnects only the visible offline session and keeps disabled recovery distinct', async () => {
  const reconnect = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const offline = { status: ClientStatus.ERROR, reconnect, loginError: new Error('private') };
  const disabled = { status: ClientStatus.LOGGED_IN, serverDisabled: true, reconnect: vi.fn() };
  context.allServers = [
    { id: 'a', label: 'Home', client: offline },
    { id: 'b', label: 'Work', client: disabled },
    { id: 'c', label: 'Hidden', hidden: true, client: offline },
    { id: 'd', label: 'Signed out', client: { status: ClientStatus.LOGGED_OUT } },
    { id: 'e', label: 'Owner', client: { ...disabled, account: { role: 'owner' } } },
  ];
  const render = mount();
  const empty = vi.fn(() => null);
  const banners = () =>
    render(createElement(ServerErrors, { errors: [], disconnected: 'visible', fallback: createElement(empty) }));
  await banners();
  expect(messages).toEqual(['connections.offline Home', 'connections.unavailable Work']);
  await act(async () => buttons[0].onPress());
  expect(toast.error).toHaveBeenCalledExactlyOnceWith('connections.retryFailed');
  await act(async () => buttons[0].onPress());
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('connections.restored');
  expect(disabled.reconnect).not.toHaveBeenCalled();
  offline.status = ClientStatus.LOGGED_IN;
  messages.length = 0;
  await banners();
  expect(messages).toEqual(['connections.unavailable Work']);
  expect(empty).not.toHaveBeenCalled();
  disabled.serverDisabled = false;
  await banners();
  expect(empty).toHaveBeenCalledOnce();
});

it('dismisses only the affected server across tabs and keeps retry available in its own folder', async () => {
  const home = { id: 'a', label: 'Home', client: { status: ClientStatus.ERROR } };
  const work = { id: 'b', label: 'Work', client: { status: ClientStatus.LOGGED_IN, account: { role: 'user' } } };
  context.allServers = [home, work];
  context.filteredServers = [work];
  context.dismissServerError = vi.fn((id) => {
    context.allServers.find((server) => server.id === id).dismissedError = {};
  });
  const render = mount();
  const fallback = vi.fn(() => null);
  const tab = (key, serverId) => {
    buttons.length = 0;
    messages.length = 0;
    return render(
      createElement(ServerErrors, {
        key,
        serverId,
        disconnected: key === 'backups' ? 'backups' : 'visible',
        fallback: createElement(fallback),
        errors: [{ serverId: 'a', label: 'Home', error: new Error(), refetch: vi.fn() }],
      })
    );
  };
  await tab('backups');
  expect(buttons.some((button) => button.accessibilityLabel === 'close')).toBe(true);
  await tab('notes');
  expect(messages).toEqual(['connections.offline Home']);
  await act(async () => buttons.find((button) => button.accessibilityLabel === 'close').onPress());
  expect(context.dismissServerError).toHaveBeenCalledExactlyOnceWith('a');
  await tab('notifications');
  expect(messages).toEqual([]);
  expect(fallback).toHaveBeenCalledOnce();
  await tab('backups');
  expect(messages).toEqual([]);
  await tab('files', 'a');
  expect(messages).toEqual(['connections.offline Home']);
  expect(buttons.map((button) => button.children)).toEqual(['retry']);
  context.filteredServers = [];
  await tab('groups');
  expect(messages).toEqual(['connections.offline Home']);
  expect(buttons.map((button) => button.children)).toEqual(['retry']);
});
