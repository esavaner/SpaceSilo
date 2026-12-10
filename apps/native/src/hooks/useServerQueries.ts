import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';

export type ServerQueryError = {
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
  queryFn: (server: ServerConnectionWithClient) => Promise<T[]>;
  enabled?: boolean | ((server: ServerConnectionWithClient) => boolean);
};

export const toServerQueryErrors = (
  servers: ServerConnectionWithClient[],
  results: { isError: boolean; error: Error | null; refetch: () => unknown }[]
): ServerQueryError[] =>
  results.flatMap((result, index) => {
    const server = servers[index];
    return result.isError && server
      ? [
          {
            serverId: server.id,
            label: server.label,
            error: result.error ?? new Error('Request failed'),
            refetch: () => void result.refetch(),
          },
        ]
      : [];
  });

/**
 * Runs one query per server and merges the results, so a slow or failing server
 * never blocks or blanks the others. Query functions should throw on failure.
 */
export const useServerQueries = <T extends object>({
  resource,
  servers,
  params,
  queryFn,
  enabled = true,
}: UseServerQueriesOptions<T>) => {
  const results = useQueries({
    queries: servers.map((server) => ({
      queryKey: [resource, server.id, ...(params?.(server) ?? [])],
      queryFn: async () => (await queryFn(server)).map((item) => ({ ...item, serverId: server.id })),
      enabled: typeof enabled === 'function' ? enabled(server) : enabled,
    })),
  });

  return {
    data: results.flatMap((result) => result.data ?? []),
    isLoading: results.some((result) => result.isLoading),
    isFetching: results.some((result) => result.isFetching),
    errors: toServerQueryErrors(servers, results),
    refetch: () => results.forEach((result) => void result.refetch()),
  };
};

export const useDebouncedServerSearch = <T extends object>({
  resource,
  servers,
  queryFn,
  enabled = true,
  delayMs = 1000,
}: {
  resource: string;
  servers: ServerConnectionWithClient[];
  queryFn: (server: ServerConnectionWithClient, query: string) => Promise<T[]>;
  enabled?: boolean;
  delayMs?: number;
}) => {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const normalizedInput = input.trim();

  useEffect(() => {
    if (!normalizedInput) {
      setQuery('');
      return;
    }
    const timeout = setTimeout(() => setQuery(normalizedInput), delayMs);
    return () => clearTimeout(timeout);
  }, [normalizedInput, delayMs]);

  const { data, isLoading } = useServerQueries({
    resource,
    servers,
    params: () => [query],
    queryFn: (server) => queryFn(server, query),
    enabled: enabled && Boolean(query),
  });

  return {
    clearSearch: () => setInput(''),
    isSearching: Boolean(normalizedInput) && (normalizedInput !== query || isLoading),
    query: input,
    results: normalizedInput === query ? data : [],
    setQuery: setInput,
  };
};

export const useServerClient = () => {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  return (serverId: string) => {
    const server = allServers.find((item) => item.id === serverId);
    if (!server) throw new Error(t('common.messages.serverConnectionErr.NotFound', { serverId }));
    return server.client;
  };
};
