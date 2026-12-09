import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClientStatus } from '@/api/_client';
import { canEditGroup, type GroupListItem, useGroupList } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';

type UseUploadDestinationOptions = {
  initialAlbumId?: string;
  initialGroupId?: string;
  initialServerId?: string;
  includeAlbums: boolean;
  loggedInOnly?: boolean;
  personalGroupOnly?: boolean;
};

export const getUploadGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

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
  const writableGroups = groups.filter(canEditGroup);
  const serverGroups = writableGroups
    .filter((group) => group.serverId === selectedServerId && (!personalGroupOnly || group.personal))
    .sort((left, right) => {
      const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
      return personalDifference || left.name.localeCompare(right.name);
    });
  const initialGroup = serverGroups.find((group) => group.id === initialGroupId);
  const targetGroup = personalGroupOnly
    ? (serverGroups.find((group) => group.personal) ?? null)
    : (serverGroups.find((group) => getUploadGroupKey(group) === requestedGroupKey) ??
      initialGroup ??
      serverGroups.find((group) => group.personal) ??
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
