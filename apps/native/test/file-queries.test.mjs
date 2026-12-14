import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useServerQueries } from '../src/hooks/useServerQueries';
import { useGroupDestination } from '../src/hooks/useGroupDestination';
import { useFileList } from '../src/hooks/useFileList';
import { getListState, mergeServerErrors } from '../src/utils/list-state';

const servers = vi.hoisted(() => [
  { id: 'a', label: 'Home', client: { account: { id: 'user' } } },
  { id: 'b', label: 'Work', client: { account: { id: 'user' } } },
]);

vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers, filteredServers: servers }) }));
vi.mock('@/utils/file-pages', () => import('../src/utils/file-pages'));
vi.mock('@/utils/list-state', () => import('../src/utils/list-state'));

it('shows the first error per server with its original retry action', () => {
  const group = { serverId: 'a', refetch: vi.fn() };
  const file = { serverId: 'b', refetch: vi.fn() };
  const errors = mergeServerErrors([group], [file, { serverId: 'a' }], [{ serverId: 'b' }]);
  expect(errors).toEqual([group, file]);
});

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
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const folder = () => capture(client, () => useFileList({ path: 'music' }));
  expect(folder().listState).toBe('loading');

  client.setQueryData(['groups', 'a'], [{ id: 'g', serverId: 'a', access: 'read' }]);
  const key = ['files', 'a', 'music', ['g'], 'user', { sort: 'name', order: 1 }, false, 0];
  const file = { name: 'song', uri: 'music/song', groupId: 'g', serverId: 'a' };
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

it('distinguishes loading another page from refreshing cached pages', () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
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
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['groups', 'a'], [{ id: 'g', serverId: 'a', access }]);
  client.setQueryData(['groups', 'b'], []);
  client.setQueryData(['files', 'a', 'music', ['g'], 'user', { sort: 'name', order: 1 }, false, 0], []);
  const result = capture(client, () => useFileList({ path: 'music' }));
  expect(result.items).toEqual([]);
  expect(result.isLoading).toBe(false);
  expect(result.canAdd).toBe(access === 'edit');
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
