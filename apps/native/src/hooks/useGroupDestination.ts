import { useState } from 'react';
import { canEditGroup, compareGroups, getGroupKey, useGroupList, type GroupListItem } from './useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import type { FileFolder } from './useFileList';
import type { GroupLocation } from '@/utils/group-transfers';

export type DestinationOptions = {
  folder?: FileFolder;
  initialGroupId?: string;
  initialServerId?: string;
  deviceMedia?: boolean;
};

type Editor = { current?: GroupLocation; groups?: GroupListItem[] };

export function useGroupDestination({
  current,
  groups: editorGroups,
  folder,
  initialGroupId,
  initialServerId,
  deviceMedia = false,
}: DestinationOptions & Editor = {}) {
  const { servers, filteredServers, defaultDestination } = useServerContext();
  // Existing content and folders stay on their original server. New items can target hidden connections.
  const availableServers = folder ? filteredServers.filter((server) => server.id === folder.serverId) : servers;
  const { groups, groupErrors, isGroupsLoading } = useGroupList({
    serverId: current?.serverId,
    serverScope: current ? undefined : availableServers,
  });
  const fallback = folder?.serverId ?? defaultDestination?.id ?? availableServers[0]?.id ?? '';
  const [requestedServerId, selectServer] = useState(current?.serverId ?? initialServerId ?? fallback);
  const selectedServerId =
    current?.serverId ??
    (availableServers.some((server) => server.id === requestedServerId) ? requestedServerId : fallback);
  const selectedServer = availableServers.find((server) => server.id === selectedServerId) ?? null;
  const serverGroups = (current ? (editorGroups ?? []) : groups)
    .filter(
      (group) =>
        group.serverId === selectedServerId &&
        canEditGroup(group) &&
        (!deviceMedia || group.personal) &&
        (!folder || (group.id === folder.groupId && !groupErrors.length))
    )
    .sort(compareGroups);
  const initialGroup = current ?? (editorGroups && serverGroups[0]);
  const [key, selectGroup] = useState(() => (initialGroup ? getGroupKey(initialGroup) : ''));
  const targetGroup = deviceMedia
    ? (serverGroups[0] ?? null)
    : (serverGroups.find((group) => getGroupKey(group) === key) ??
      serverGroups.find((group) => group.id === initialGroupId) ??
      serverGroups[0] ??
      null);

  return {
    availableServers: current ? [] : availableServers,
    selectedServer,
    selectedServerId,
    selectServer,
    serverGroups,
    targetGroup,
    selectGroup,
    groupErrors,
    isGroupsLoading,
  };
}
