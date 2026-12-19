import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClientStatus } from '@/api/_client';
import { canEditGroup, compareGroups, getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import type { FileFolder } from './useFileList';

type UseUploadDestinationOptions = {
  folder?: FileFolder;
  initialAlbumId?: string;
  initialGroupId?: string;
  initialServerId?: string;
  includeAlbums: boolean;
  deviceMedia?: boolean;
};

export const useUploadDestination = ({
  folder,
  initialAlbumId,
  initialGroupId,
  initialServerId,
  includeAlbums,
  deviceMedia = false,
}: UseUploadDestinationOptions) => {
  const { servers, filteredServers, defaultDestination } = useServerContext();
  const availableServers = folder
    ? filteredServers.filter((server) => server.id === folder.serverId)
    : deviceMedia
      ? servers.filter((server) => server.client.status === ClientStatus.LOGGED_IN)
      : servers;
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ serverScope: folder ? availableServers : servers });
  const fallback = folder?.serverId ?? defaultDestination?.id ?? availableServers[0]?.id ?? '';
  const [requestedServerId, setRequestedServerId] = useState(initialServerId ?? fallback);
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const [requestedAlbumId, setRequestedAlbumId] = useState(initialAlbumId ?? '');
  const selectedServerId = availableServers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : fallback;
  const selectedServer = availableServers.find((server) => server.id === selectedServerId) ?? null;
  const serverGroups = groups
    .filter(
      (group) =>
        group.serverId === selectedServerId &&
        canEditGroup(group) &&
        (!deviceMedia || group.personal) &&
        (!folder || (group.id === folder.groupId && !groupErrors.length))
    )
    .sort(compareGroups);
  const targetGroup = deviceMedia
    ? (serverGroups[0] ?? null)
    : (serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ??
      serverGroups.find((group) => group.id === initialGroupId) ??
      serverGroups[0] ??
      null);
  const {
    data: albums = [],
    isPending: isAlbumsPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['upload-destination-albums', selectedServerId, targetGroup?.id],
    queryFn: () => selectedServer!.client.album.findAll({ groupId: targetGroup!.id }),
    enabled: includeAlbums && Boolean(selectedServer && targetGroup),
  });

  useEffect(() => {
    if (requestedAlbumId && !isAlbumsPending && !albums.some((album) => album.id === requestedAlbumId)) {
      setRequestedAlbumId('');
    }
  }, [albums, isAlbumsPending, requestedAlbumId]);

  const selectServer = (serverId: string) => {
    setRequestedServerId(serverId);
    setRequestedGroupKey('');
    setRequestedAlbumId('');
  };

  const selectGroup = (groupKey: string) => {
    setRequestedGroupKey(groupKey);
    setRequestedAlbumId('');
  };

  return {
    albums,
    albumsError,
    availableServers,
    deviceMedia,
    groupErrors,
    includeAlbums,
    isAlbumsPending,
    isGroupsLoading,
    requestedAlbumId,
    selectedServer,
    selectedServerId,
    selectGroup,
    selectServer,
    serverGroups,
    setRequestedAlbumId,
    showGroupSelect: !deviceMedia && !folder,
    targetGroup,
  };
};
