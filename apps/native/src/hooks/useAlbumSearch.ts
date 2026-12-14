import { type AlbumSearchResponse } from '@repo/shared/common';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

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
  return useDebouncedServerSearch({
    resource: 'album-search',
    servers: serverScope ?? filteredServers,
    queryFn: async (server, search) =>
      (await server.client.album.search(search)).map((album) => ({ ...album, label: server.label })),
    enabled,
  });
};
