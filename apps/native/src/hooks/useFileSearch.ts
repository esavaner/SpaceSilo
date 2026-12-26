import { useIsFocused } from 'expo-router';
import { type FileSearchResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

export type FileSearchItem = FileSearchResponse & {
  serverId: string;
};

export const useFileSearch = (shelfIdsByServer: Map<string, string[]>) => {
  const isFocused = useIsFocused();
  const { filteredServers } = useServerContext();
  return useDebouncedServerSearch({
    resource: 'file-search',
    enabled: isFocused,
    servers: filteredServers.filter((server) => shelfIdsByServer.has(server.id)),
    params: (server) => [shelfIdsByServer.get(server.id), server.client.account?.id],
    queryFn: (server, query, signal) =>
      server.client.files.search({ query, shelfIds: shelfIdsByServer.get(server.id)! }, signal),
  });
};
