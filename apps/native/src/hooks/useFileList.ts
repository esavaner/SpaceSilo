import { useEffect, useState } from 'react';
import { canEditGroup, getGroupKey, useGroupList } from './useGroupList';
import { useServerQueries } from './useServerQueries';
import { useServerContext } from '@/providers/ServerProvider';
import { type FileSort } from '@repo/shared/common';
import { FILE_PAGE_SIZE, getFileKey, mergeFilePages, type FileListItem } from '@/utils/file-pages';
import { getListState } from '@/utils/list-state';

export { getFileKey, type FileListItem };

type Props = {
  enabled?: boolean;
  onPathChange?: (path: string) => void;
  onFileSelect?: (fileUri: string, groupId: string, serverId: string) => void;
  path?: string;
  serverId?: string;
  directoriesOnly?: boolean;
};

export type SortBy = FileSort['sort'];
export type Comparator = FileSort;

export const useFileList = ({
  enabled = true,
  onPathChange,
  onFileSelect,
  path = '',
  serverId,
  directoriesOnly = false,
}: Props) => {
  const { servers, filteredServers } = useServerContext();
  const queryServers = serverId ? servers.filter((server) => server.id === serverId) : filteredServers;
  const {
    groups,
    groupErrors,
    groupsPersonal,
    groupsShared,
    handleToggleIncludedGroup,
    includedGroups,
    isGroupIncluded,
    isGroupsLoading,
    isGroupsFetching,
  } = useGroupList({ enabled, serverId });
  const [currentPath, setCurrentPath] = useState(path);
  const [selectedKeys, setSelectedKeys] = useState(() => new Set<string>());
  const [comparator, setComparator] = useState<Comparator>({ sort: 'name', order: 1 });

  const groupIdsByServer = new Map<string, string[]>();
  for (const group of includedGroups) {
    const ids = groupIdsByServer.get(group.serverId) ?? [];
    ids.push(group.id);
    groupIdsByServer.set(group.serverId, ids);
  }
  for (const ids of groupIdsByServer.values()) ids.sort();
  // A slow group query resolving must not reset pages already read on another server.
  const listKey = JSON.stringify([
    currentPath,
    comparator,
    directoriesOnly,
    queryServers.map((server) => [server.id, server.client.account?.id]),
    groups
      .filter((group) => !isGroupIncluded(group))
      .map(getGroupKey)
      .sort(),
  ]);
  const [paging, setPaging] = useState<{ key: string; counts: Record<string, number> }>({ key: listKey, counts: {} });
  const counts = paging.key === listKey ? paging.counts : {};

  useEffect(() => {
    setSelectedKeys(new Set());
    setPaging({ key: listKey, counts: {} });
  }, [listKey]);

  const {
    sources,
    isLoading: isFilesLoading,
    isFetching: isFilesFetching,
    errors: fileErrors,
  } = useServerQueries({
    resource: 'files',
    servers: queryServers.filter((server) => groupIdsByServer.has(server.id)),
    params: (server) => [
      currentPath,
      groupIdsByServer.get(server.id),
      server.client.account?.id,
      comparator,
      directoriesOnly,
    ],
    pageCount: (server) => counts[server.id] ?? 1,
    queryFn: (server, page) =>
      server.client.files.findAll({
        items: (groupIdsByServer.get(server.id) ?? []).map((groupId) => ({ groupId, path: currentPath })),
        ...comparator,
        directoriesOnly,
        skip: page * FILE_PAGE_SIZE,
        take: FILE_PAGE_SIZE + 1,
      }),
    enabled,
  });

  const { items, next } = mergeFilePages(sources, comparator);
  const loadMore = () => {
    if (!enabled || !next) return;
    setPaging({ key: listKey, counts: { ...counts, [next.serverId]: next.page + 1 } });
  };
  const selectedItems = items.filter((item) => selectedKeys.has(getFileKey(item)));

  const hasSelectedItems = selectedItems.length > 0;
  const hasSelectedAll = items.length > 0 && selectedItems.length === items.length;

  const handlePathClick = (newPath: string) => {
    if (selectedItems.length > 0) {
      return;
    }
    setCurrentPath(newPath);
    onPathChange?.(newPath);
  };

  const handleSelectItem = (item: FileListItem) => {
    const itemKey = getFileKey(item);
    const next = new Set(selectedItems.map(getFileKey));
    if (!next.delete(itemKey)) next.add(itemKey);
    setSelectedKeys(next);
  };

  const handleClearSelection = () => {
    setSelectedKeys(new Set());
  };

  const handleSelectAll = () => {
    setSelectedKeys(new Set(items.map(getFileKey)));
  };

  const handleSort = (sort: SortBy) => {
    setComparator((prev) => ({ sort, order: prev.sort === sort && prev.order === 1 ? -1 : 1 }));
  };

  const handleItemClick = (item: FileListItem) => {
    if (hasSelectedItems) return handleSelectItem(item);
    if (item.isDirectory) return handlePathClick(item.uri);
    onFileSelect?.(item.uri, item.groupId, item.serverId);
  };

  return {
    comparator,
    currentPath,
    setCurrentPath,
    items,
    listKey,
    loadMore,
    hasMore: Boolean(next),
    canAdd: includedGroups.some(canEditGroup),
    isLoading: isGroupsLoading || isFilesLoading,
    listState: getListState(
      items.length,
      isGroupsFetching || isFilesFetching,
      sources.some((source) => source.isLoadingMore)
    ),
    serverErrors: [
      ...groupErrors,
      ...fileErrors.filter((error) => !groupErrors.some((groupError) => groupError.serverId === error.serverId)),
    ],
    groups,
    groupsPersonal,
    groupsShared,
    includedGroups,
    handleItemClick,
    handleClearSelection,
    handleToggleIncludedGroup,
    handlePathClick,
    handleSelectAll,
    handleSelectItem,
    handleSort,
    hasSelectedAll,
    hasSelectedItems,
    isGroupIncluded,
    selectedKeys,
    selectedItems,
  };
};
