import { useEffect, useState } from 'react';
import { useGroupAlbums } from '@/hooks/useGroupAlbums';
import { useGroupDestination, type DestinationOptions } from './useGroupDestination';

type Options = DestinationOptions & { initialAlbumId?: string; includeAlbums: boolean };

export function useUploadDestination({ initialAlbumId, includeAlbums, ...options }: Options) {
  const destination = useGroupDestination(options);
  const { selectedServer, targetGroup } = destination;
  const [requestedAlbumId, setRequestedAlbumId] = useState(initialAlbumId ?? '');
  const { albums, albumsError, isAlbumsPending } = useGroupAlbums(selectedServer, targetGroup?.id, includeAlbums);

  useEffect(() => {
    if (requestedAlbumId && !isAlbumsPending && !albums.some((album) => album.id === requestedAlbumId)) {
      setRequestedAlbumId('');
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
      destination.selectGroup('');
      setRequestedAlbumId('');
    },
    selectGroup(groupKey: string) {
      destination.selectGroup(groupKey);
      setRequestedAlbumId('');
    },
    setRequestedAlbumId,
    showGroupSelect: !options.deviceMedia && !options.folder,
  };
}
