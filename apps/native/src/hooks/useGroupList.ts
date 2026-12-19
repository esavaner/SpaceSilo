import type { TFunction } from 'i18next';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import {
  hasGroupAccess,
  hasServerWideAccess,
  hasGroupOwnerAccess,
  type GroupAccessRequirement,
  type GroupResponse,
  type UserResponse,
} from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useServerQueries } from './useServerQueries';
import { observeServerMedia } from '../lib/device-media-refresh';

export const groupAccessOptions = (t: TFunction) =>
  (['admin', 'edit', 'read'] as const).map((value) => ({ label: t(`files.access.${value}`), value }));

export type GroupDetail = GroupResponse & { serverId: string };
export type GroupListItem = GroupDetail & {
  access: GroupAccessRequirement;
};

export const getGroupKey = (group: { serverId: string } & ({ id: string } | { groupId: string })) =>
  `${group.serverId}:${'groupId' in group ? group.groupId : group.id}`;

export const getGroupAccess = (group: GroupResponse, account: UserResponse | undefined): GroupListItem['access'] => {
  if (hasGroupOwnerAccess(account?.role, account?.id, group.ownerId)) return 'owner';
  return group.members.find((member) => member.userId === account?.id)?.access ?? 'read';
};

export const canEditGroup = (group: Pick<GroupListItem, 'access'>) => hasGroupAccess(group.access, 'edit');

// Server admins can also see other users' personal groups.
export const isOwnPersonalGroup = (group: GroupListItem | undefined, accountId: string | undefined) =>
  group?.personal && group.ownerId === accountId;

export const compareGroups = (left: GroupListItem, right: GroupListItem) =>
  Number(Boolean(right.personal)) - Number(Boolean(left.personal)) || left.name.localeCompare(right.name);

export const canAdminGroup = (group: Pick<GroupListItem, 'access'>) => hasGroupAccess(group.access, 'admin');

type UseGroupListOptions = {
  enabled?: boolean;
  serverId?: string;
  serverScope?: ServerConnectionWithClient[];
  includeAllServers?: boolean;
  initialExcludedGroupKeys?: string[];
  pruneExcluded?: boolean;
};

export const useGroupList = ({
  enabled = true,
  serverId,
  serverScope,
  includeAllServers = false,
  initialExcludedGroupKeys = [],
  pruneExcluded = true,
}: UseGroupListOptions = {}) => {
  const { servers, filteredServers } = useServerContext();
  const [excludedGroupKeys, setExcludedGroupKeys] = useState(initialExcludedGroupKeys);
  const availableServers = serverScope ?? (includeAllServers ? servers : filteredServers);
  const queryServers = serverId ? availableServers.filter((server) => server.id === serverId) : availableServers;

  const {
    data: groupList,
    sources,
    isLoading: isGroupsLoading,
    isFetching: isGroupsFetching,
    errors: groupErrors,
    refetch: refetchGroups,
  } = useServerQueries({
    resource: 'groups',
    servers: queryServers,
    enabled,
    queryFn: async (server) => {
      const account = server.client.account;
      const observedAt = Date.now();
      const groups = hasServerWideAccess(account?.role)
        ? await server.client.groups.findAll()
        : await server.client.groups.findUserGroups();
      if (account && server.client.account?.id === account.id) {
        void observeServerMedia({ serverId: server.id, accountId: account.id }, observedAt, {
          groups: groups.map((group) => group.id),
        });
      }
      return groups.map((group) => ({
        ...group,
        access: getGroupAccess(group, account),
      }));
    },
  });

  const excludedGroupKeySet = new Set(excludedGroupKeys);
  const isGroupIncluded = (group: Pick<GroupListItem, 'id' | 'serverId'>) =>
    !excludedGroupKeySet.has(getGroupKey(group));

  const availableGroupKeys = groupList.map(getGroupKey).join('|');
  const canPruneExcluded = pruneExcluded && !isGroupsLoading && groupErrors.length === 0;

  useEffect(() => {
    if (!canPruneExcluded) return;
    const available = new Set(availableGroupKeys.split('|'));

    setExcludedGroupKeys((current) => {
      const next = current.filter((key) => available.has(key));
      return next.length === current.length ? current : next;
    });
  }, [availableGroupKeys, canPruneExcluded]);

  const handleToggleIncludedGroup = (group: Pick<GroupListItem, 'id' | 'serverId'>) => {
    const groupKey = getGroupKey(group);

    setExcludedGroupKeys((current) =>
      current.includes(groupKey) ? current.filter((key) => key !== groupKey) : [...current, groupKey]
    );
  };

  return {
    groups: groupList,
    // Missing groups are meaningful only once this account has a complete list.
    loadedGroupServers: new Set(
      sources.filter((source) => source.pages[0] !== undefined).map((source) => source.serverId)
    ),
    excludedGroupKeys,
    refetchGroups,
    groupErrors,
    includedGroups: groupList.filter(isGroupIncluded),
    isGroupsLoading,
    isGroupsFetching,
    isFetchingGroupsOn: (id: string) => sources.some((source) => source.serverId === id && source.isFetching),
    isGroupIncluded,
    handleToggleIncludedGroup,
  };
};
