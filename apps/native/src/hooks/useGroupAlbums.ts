import { useQuery } from '@tanstack/react-query';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

export function useGroupAlbums(server: ServerConnectionWithClient | null, groupId?: string, enabled = true) {
  const canLoad = enabled && !!server && groupId !== undefined;
  const {
    data: albums = [],
    isPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['albums', server?.id, groupId, server?.client.account?.id],
    queryFn: () => server!.client.album.findAll({ groupId }),
    enabled: canLoad,
  });
  return { albums, albumsError, isLoadingAlbums: canLoad && isPending, isAlbumsPending: isPending };
}
