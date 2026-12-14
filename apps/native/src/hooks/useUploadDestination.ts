import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClientStatus } from '@/api/_client';
import { canEditGroup, compareGroups, getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';

type UseUploadDestinationOptions = {
  initialAlbumId?: string;
  initialGroupId?: string;
  initialServerId?: string;
  includeAlbums: boolean;
  loggedInOnly?: boolean;
  personalGroupOnly?: boolean;
};

export const useUploadDestination = ({
  initialAlbumId,
  initialGroupId,
  initialServerId,
  includeAlbums,
  loggedInOnly = false,
  personalGroupOnly = false,
}: UseUploadDestinationOptions) => {
  const { servers, defaultServer } = useServerContext();
  const availableServers = loggedInOnly
    ? servers.filter((server) => server.client.status === ClientStatus.LOGGED_IN)
    : servers;
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ includeAllServers: true });
  const [requestedServerId, setRequestedServerId] = useState(
    initialServerId ?? defaultServer?.id ?? availableServers[0]?.id ?? ''
  );
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const [requestedAlbumId, setRequestedAlbumId] = useState(initialAlbumId ?? '');
  const selectedServerId = availableServers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (availableServers.find((server) => server.id === defaultServer?.id)?.id ?? availableServers[0]?.id ?? '');
  const selectedServer = availableServers.find((server) => server.id === selectedServerId) ?? null;
  const serverGroups = groups
    .filter(
      (group) => group.serverId === selectedServerId && canEditGroup(group) && (!personalGroupOnly || group.personal)
    )
    .sort(compareGroups);
  const targetGroup = personalGroupOnly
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
    groupErrors,
    isAlbumsPending,
    isGroupsLoading,
    requestedAlbumId,
    selectedServer,
    selectedServerId,
    selectGroup,
    selectServer,
    serverGroups,
    setRequestedAlbumId,
    targetGroup,
  };
};
