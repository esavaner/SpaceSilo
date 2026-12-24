import { type AlbumSearchResponse } from '@repo/shared/common';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

export type AlbumSearchItem = AlbumSearchResponse & {
  serverId: string;
  label: string;
};

export const useAlbumSearch = (servers: ServerConnectionWithClient[], enabled: boolean) =>
  useDebouncedServerSearch({
    resource: 'album-search',
    servers,
    queryFn: async (server, search, signal) =>
      (await server.client.album.search(search, signal)).map((album) => ({ ...album, label: server.label })),
    enabled,
  });
