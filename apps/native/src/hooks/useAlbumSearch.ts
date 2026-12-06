import { useEffect, useState } from 'react';
import { type AlbumSearchResponse } from '@repo/shared/common';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import { useServerQueries } from './useServerQueries';

export type AlbumSearchItem = AlbumSearchResponse & {
  serverId: string;
  label: string;
};

export const useAlbumSearch = ({
  enabled = true,
  serverScope,
}: {
  enabled?: boolean;
  serverScope?: ServerConnectionWithClient[];
} = {}) => {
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

  const { data } = useServerQueries({
    resource: 'album-search',
    servers: serverScope ?? filteredServers,
    params: () => [query],
    queryFn: async (server) =>
      (await server.client.album.search(query)).map((album) => ({ ...album, label: server.label })),
    enabled: enabled && Boolean(query),
  });

  return {
    clearSearch: () => setInput(''),
    query: input,
    results: normalizedInput === query ? data : [],
    searchAlbums: setInput,
  };
};
