import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useServerQueries } from '../src/hooks/useServerQueries';
import { useFileList } from '../src/hooks/useFileList';

const servers = vi.hoisted(() => [
  { id: 'a', label: 'Home', client: { account: { id: 'user' } } },
  { id: 'b', label: 'Work', client: { account: { id: 'user' } } },
]);

vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers, filteredServers: servers }) }));
vi.mock('@/utils/file-pages', () => import('../src/utils/file-pages'));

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
