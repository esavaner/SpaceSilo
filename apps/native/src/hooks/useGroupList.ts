import { useServerContext } from '@/providers/ServerProvider';
import { type GroupResponse } from '@repo/shared';
import { useEffect, useState } from 'react';
import { useServerQueries } from './useServerQueries';

export type GroupListItem = GroupResponse & {
  serverId: string;
};

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

export const useGroupList = () => {
  const { servers } = useServerContext();
  const [excludedGroupKeys, setExcludedGroupKeys] = useState<string[]>([]);

  const {
    data: groupList,
    isLoading: isGroupsLoading,
    errors: groupErrors,
  } = useServerQueries({
    resource: 'groups',
    servers,
    queryFn: (server) => server.client.groups.findUserGroups(),
  });

  const excludedGroupKeySet = new Set(excludedGroupKeys);
  const includedGroups = groupList.filter((group) => !excludedGroupKeySet.has(getGroupKey(group)));
  const groupsPersonal = groupList.filter((group) => group.personal);
  const groupsShared = groupList.filter((group) => !group.personal);
  const isGroupIncluded = (group: Pick<GroupListItem, 'id' | 'serverId'>) =>
    !excludedGroupKeySet.has(getGroupKey(group));

  const availableGroupKeys = groupList.map(getGroupKey).join('|');
  const canPruneExcluded = !isGroupsLoading && groupErrors.length === 0;

  useEffect(() => {
    if (!canPruneExcluded) return;
    const available = new Set(availableGroupKeys.split('|'));

    setExcludedGroupKeys((current) => {
      const next = current.filter((key) => available.has(key));
      return next.length === current.length ? current : next;
    });
  }, [availableGroupKeys, canPruneExcluded]);

  const handleIncludeAllGroups = () => setExcludedGroupKeys([]);

  const handleToggleIncludedGroup = (group: Pick<GroupListItem, 'id' | 'serverId'>) => {
    const groupKey = getGroupKey(group);

    setExcludedGroupKeys((current) =>
      current.includes(groupKey) ? current.filter((key) => key !== groupKey) : [...current, groupKey]
    );
  };

  return {
    groups: groupList,
    groupErrors,
    groupsPersonal,
    groupsShared,
    includedGroups,
    isGroupsLoading,
    isGroupIncluded,
    handleIncludeAllGroups,
    handleToggleIncludedGroup,
  };
};
