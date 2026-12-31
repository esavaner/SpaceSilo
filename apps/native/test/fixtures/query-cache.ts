import { QueryClient, QueryObserver, type DefaultOptions } from '@tanstack/react-query';
import { onTestFinished, vi } from 'vitest';

export function cachedClient(queries: DefaultOptions['queries'] = { staleTime: Infinity, retry: false }) {
  const client = new QueryClient({ defaultOptions: { queries } });
  onTestFinished(() => client.clear());
  return client;
}

// An active query with cached data only needs a request when explicitly refreshed.
export function observeQuery(client: QueryClient, queryKey: unknown[], enabled = true) {
  const queryFn = vi.fn(async () => []);
  const observer = new QueryObserver(client, { queryKey, queryFn, enabled, initialData: [] });
  onTestFinished(observer.subscribe(() => {}));
  return queryFn;
}
