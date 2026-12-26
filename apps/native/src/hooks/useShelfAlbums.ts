import { useQuery } from '@tanstack/react-query';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

export function useShelfAlbums(server: ServerConnectionWithClient | null, shelfId?: string, enabled = true) {
  const canLoad = enabled && !!server && shelfId !== undefined;
  const {
    data: albums = [],
    isPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server?.id, shelfId, server?.client.account?.id],
    queryFn: () => server!.client.album.findAll({ shelfId }),
    enabled: canLoad,
  });
  return { albums, albumsError, isLoadingAlbums: canLoad && isPending, isAlbumsPending: isPending };
}
