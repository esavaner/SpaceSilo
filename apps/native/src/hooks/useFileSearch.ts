import { useEffect, useState } from 'react';
import { type FileSearchResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useServerQueries } from './useServerQueries';

export type FileSearchItem = FileSearchResponse & {
  serverId: string;
};

export const useFileSearch = () => {
  const { filteredServers } = useServerContext();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const normalizedInput = input.trim();

  useEffect(() => {
    if (!normalizedInput) {
      setQuery('');
      return;
    }

    const timeout = setTimeout(() => setQuery(normalizedInput), 1000);
    return () => clearTimeout(timeout);
  }, [normalizedInput]);

  const { data, isLoading } = useServerQueries({
    resource: 'file-search',
    servers: filteredServers,
    params: () => [query],
    queryFn: (server) => server.client.files.search({ query }),
    enabled: Boolean(query),
  });

  return {
    clearSearch: () => setInput(''),
    isSearching: Boolean(normalizedInput) && (normalizedInput !== query || isLoading),
    query: input,
    results: normalizedInput === query ? data : [],
    searchFiles: setInput,
  };
};
