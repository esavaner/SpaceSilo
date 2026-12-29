import { useEffect, useState } from 'react';
import { useShelfAlbums } from '@/hooks/useShelfAlbums';
import { useShelfDestination, type DestinationOptions } from './useShelfDestination';

type Options = DestinationOptions & { initialAlbumId?: string; includeAlbums: boolean };

export function useUploadDestination({ initialAlbumId, includeAlbums, ...options }: Options) {
  const destination = useShelfDestination(options);
  const { selectedServer, targetShelf } = destination;
  const [requestedAlbumId, setRequestedAlbumId] = useState<string | null>(initialAlbumId || null);
  const { albums, albumsError, isAlbumsPending } = useShelfAlbums(selectedServer, targetShelf?.id, includeAlbums);

  useEffect(() => {
    if (requestedAlbumId && !isAlbumsPending && !albums.some((album) => album.id === requestedAlbumId)) {
      setRequestedAlbumId(null);
    }
  }, [albums, isAlbumsPending, requestedAlbumId]);

  return {
    ...destination,
    albums,
    albumsError,
    deviceMedia: options.deviceMedia,
    includeAlbums,
    isAlbumsPending,
    requestedAlbumId,
    selectServer(serverId: string) {
      destination.selectServer(serverId);
      destination.selectShelf('');
      setRequestedAlbumId(null);
    },
    selectShelf(shelfKey: string) {
      destination.selectShelf(shelfKey);
      setRequestedAlbumId(null);
    },
    setRequestedAlbumId,
    showShelfSelect: !options.deviceMedia && !options.folder,
  };
}
