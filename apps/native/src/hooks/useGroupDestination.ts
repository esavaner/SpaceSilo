import { useState } from 'react';
import { canEditGroup, compareGroups, getGroupKey, useGroupList, type GroupListItem } from './useGroupList';
import { useServerContext } from '@/providers/ServerProvider';

type Editor = { current?: { serverId: string; groupId: string }; groups: GroupListItem[] };

export const useGroupDestination = (editor?: Editor) => {
  const existing = editor?.current;
  const { servers, defaultDestination } = useServerContext();
  const { groups, groupErrors, isGroupsLoading } = useGroupList({
    serverId: existing?.serverId,
    serverScope: existing ? undefined : servers,
  });
  const fallback = defaultDestination?.id ?? servers[0]?.id ?? '';
  const [requestedServerId, selectServer] = useState(existing?.serverId ?? fallback);
  const selectedServerId =
    existing?.serverId ?? (servers.some((server) => server.id === requestedServerId) ? requestedServerId : fallback);
  const serverGroups = (existing ? editor.groups : groups)
    .filter((group) => group.serverId === selectedServerId && canEditGroup(group))
    .sort(compareGroups);
  const initialGroup = existing ?? (editor && serverGroups[0]);
  const [key, selectGroup] = useState(initialGroup ? getGroupKey(initialGroup) : '');
  const targetGroup = serverGroups.find((group) => getGroupKey(group) === key) ?? serverGroups[0] ?? null;

  return {
    availableServers: existing ? [] : servers,
    selectedServerId,
    selectServer,
    serverGroups,
    targetGroup,
    selectGroup,
    groupErrors,
    isGroupsLoading,
  };
};
