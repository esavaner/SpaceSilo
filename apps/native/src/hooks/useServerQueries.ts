import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { LocalMessageError } from '../i18n/translate';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';

export type ServerQueryError = {
  resource: string;
  serverId: string;
  label: string;
  error: Error;
  refetch: () => void;
};

type UseServerQueriesOptions<T> = {
  /** First key segment; every server-backed key is `[resource, serverId, ...params]`. */
  resource: string;
  servers: ServerConnectionWithClient[];
  params?: (server: ServerConnectionWithClient) => readonly unknown[];
  pageCount?: (server: ServerConnectionWithClient) => number;
  queryFn: (server: ServerConnectionWithClient, page: number, context: { signal: AbortSignal }) => Promise<T[]>;
  enabled?: boolean;
  refetchInterval?: number;
};

/**
 * Runs one query per server (or per requested page) so a slow or failing server
 * never blocks or blanks the others. Query functions should throw on failure.
 */
export const useServerQueries = <T extends object>({
  resource,
  servers,
  params,
  pageCount,
  queryFn,
  enabled = true,
  refetchInterval,
}: UseServerQueriesOptions<T>) => {
  const counts = servers.map((server) => pageCount?.(server) ?? 1);
  const results = useQueries({
    queries: servers.flatMap((server, index) =>
      Array.from({ length: counts[index] }, (_, page) => ({
        queryKey: [resource, server.id, ...(params?.(server) ?? []), ...(pageCount ? [page] : [])],
        // Let each resource opt into cancellation by reading the query's signal.
        queryFn: async (context) =>
          (await queryFn(server, page, context)).map((item) => ({ ...item, serverId: server.id })),
        // A self-hosted server can still be reachable on a LAN without internet access.
        networkMode: 'always' as const,
        refetchInterval,
        enabled,
      }))
    ),
  });

  const errors: ServerQueryError[] = [];
  let offset = 0;
  const sources = servers.map((server, index) => {
    const pages = results.slice(offset, offset + counts[index]);
    offset += counts[index];
    const failed = pages.filter((page) => page.isError);
    if (failed.length) {
      errors.push({
        resource,
        serverId: server.id,
        label: server.label,
        error: failed[0].error ?? new Error('Request failed'),
        refetch: () => failed.forEach((page) => void page.refetch()),
      });
    }
    return {
      serverId: server.id,
      pages: pages.map((page) => page.data),
      isFetching: pages.some((page) => page.isFetching),
      isLoadingMore: pages.some((page, index) => index > 0 && page.isLoading),
      firstPageFailed: pages[0]?.isError,
      isError: failed.length > 0,
    };
  });

  // Paged lists merge their sources directly. Only flatten pages for consumers that read data.
  let combined: (T & { serverId: string })[] | undefined;
  return {
    sources,
    refetch: () => Promise.all(results.map((result) => result.refetch())),
    get data() {
      return (combined ??= results.flatMap((result) => result.data ?? []));
    },
    isLoading: results.some((result) => result.isLoading),
    isFetching: results.some((result) => result.isFetching),
    errors,
  };
};

export function useServerPaging(scope: string) {
  const [paging, setPaging] = useState<{ scope: string; counts: Record<string, number> }>({ scope, counts: {} });
  const counts = paging.scope === scope ? paging.counts : {};
  if (paging.scope !== scope) setPaging({ scope, counts });
  return {
    pageCount: (server: ServerConnectionWithClient) => counts[server.id] ?? 1,
    loadPage: ({ serverId, page }: { serverId: string; page: number }) =>
      setPaging({ scope, counts: { ...counts, [serverId]: page + 1 } }),
  };
}

export function useDebouncedQuery(input: string, delay: number) {
  const [query, setQuery] = useState('');
  const search = input.trim();
  useEffect(() => {
    if (!search) {
      setQuery('');
      return;
    }
    const timeout = setTimeout(() => setQuery(search), delay);
    return () => clearTimeout(timeout);
  }, [search, delay]);
  return { query, pending: search !== query };
}

export const useDebouncedServerSearch = <T extends object>({
  resource,
  servers,
  params,
  queryFn,
  enabled = true,
  delay = 1000,
}: {
  resource: string;
  servers: ServerConnectionWithClient[];
  params?: UseServerQueriesOptions<T>['params'];
  queryFn: (server: ServerConnectionWithClient, query: string, signal: AbortSignal) => Promise<T[]>;
  enabled?: boolean;
  delay?: number;
}) => {
  const [input, setInput] = useState('');
  const { query, pending } = useDebouncedQuery(input, delay);
  const active = enabled && Boolean(query) && !pending;
  const { data, errors, refetch, isLoading } = useServerQueries({
    resource,
    servers: active ? servers : [],
    params: (server) => [query, ...(params?.(server) ?? [])],
    queryFn: (server, _, { signal }) => queryFn(server, query, signal),
  });

  return {
    clearSearch: () => setInput(''),
    refetch: active ? refetch : undefined,
    isLoading: pending || isLoading,
    query: input,
    results: data,
    errors,
    setQuery: setInput,
  };
};

export const useServerClient = () => {
  const { allServers } = useServerContext();
  return (serverId: string) => {
    const server = allServers.find((item) => item.id === serverId);
    if (!server) throw new LocalMessageError('connections.missing', { serverId });
    return server.client;
  };
};
