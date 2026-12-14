import { useIsFocused } from 'expo-router';
import { type FileSearchResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

export type FileSearchItem = FileSearchResponse & {
  serverId: string;
};

export const useFileSearch = () => {
  const isFocused = useIsFocused();
  const { filteredServers } = useServerContext();
  return useDebouncedServerSearch({
    resource: 'file-search',
    enabled: isFocused,
    servers: filteredServers,
    queryFn: (server, search) => server.client.files.search({ query: search }),
  });
};
