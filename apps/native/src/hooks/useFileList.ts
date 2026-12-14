import { compareAsc } from 'date-fns';
import { useEffect, useState } from 'react';
import { getGroupKey, useGroupList } from './useGroupList';
import { useServerQueries } from './useServerQueries';
import { useServerContext } from '@/providers/ServerProvider';
import { type FileResponse } from '@repo/shared/common';

type Props = {
  enabled?: boolean;
  onPathChange?: (path: string) => void;
  onFileSelect?: (fileUri: string, groupId: string, serverId: string) => void;
  path?: string;
  serverId?: string;
};

export type SortBy = 'name' | 'size' | 'date' | 'type';

export type Comparator = {
  sort: SortBy;
  order: number;
};

export type FileListItem = FileResponse & {
  serverId: string;
};

export const getFileKey = (item: Pick<FileListItem, 'uri' | 'groupId' | 'serverId'>) =>
  `${getGroupKey(item)}:${item.uri}`;

const comparators: Record<SortBy, (a: FileListItem, b: FileListItem) => number> = {
  name: (a, b) => a.name.localeCompare(b.name),
  size: (a, b) => (a?.size || 0) - (b?.size || 0),
  date: (a, b) => compareAsc(a.modificationTime, b.modificationTime),
  type: (a, b) => {
    if (a.isDirectory || b.isDirectory) return 0;
    const extA = a.name.split('.').pop() || '';
    const extB = b.name.split('.').pop() || '';
    return extA.localeCompare(extB);
  },
};

export const useFileList = ({ enabled = true, onPathChange, onFileSelect, path = '', serverId }: Props) => {
  const { servers, filteredServers } = useServerContext();
  const queryServers = serverId ? servers.filter((server) => server.id === serverId) : filteredServers;
  const visibleServerIds = queryServers.map((server) => server.id).join('|');
  const {
    groups,
    groupErrors,
    groupsPersonal,
    groupsShared,
    handleToggleIncludedGroup,
    includedGroups,
    isGroupIncluded,
    isGroupsLoading,
  } = useGroupList({ enabled, serverId });
  const [currentPath, setCurrentPath] = useState(path);
  const [selectedItems, setSelectedItems] = useState<FileListItem[]>([]);
  const [comparator, setComparator] = useState<Comparator>({ sort: 'name', order: 1 });

  useEffect(() => {
    setSelectedItems([]);
  }, [visibleServerIds]);

  const groupIdsByServer = new Map<string, string[]>();
  for (const group of groups) {
    groupIdsByServer.set(group.serverId, [...(groupIdsByServer.get(group.serverId) ?? []), group.id].sort());
  }

  // All groups are fetched per server; the group filter is applied locally so toggling it needs no request.
  const {
    data: files,
    isLoading: isFilesLoading,
    errors: fileErrors,
  } = useServerQueries({
    resource: 'files',
    servers: queryServers,
    params: (server) => [currentPath, groupIdsByServer.get(server.id) ?? []],
    queryFn: (server) =>
      server.client.files.findAll({
        items: (groupIdsByServer.get(server.id) ?? []).map((groupId) => ({ groupId, path: currentPath })),
      }),
    enabled: (server) => enabled && Boolean(groupIdsByServer.get(server.id)?.length),
  });

  const items = files
    .filter((file) => isGroupIncluded({ id: file.groupId, serverId: file.serverId }))
    .sort((a, b) => comparators[comparator.sort](a, b) * comparator.order)
    .sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -comparator.order;
      if (!a.isDirectory && b.isDirectory) return comparator.order;
      return 0;
    });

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
    const isSelected = selectedItems.some((i) => getFileKey(i) === itemKey);
    if (isSelected) {
      setSelectedItems(selectedItems.filter((i) => getFileKey(i) !== itemKey));
    } else {
      setSelectedItems([...selectedItems, item]);
    }
  };

  const handleClearSelection = () => {
    setSelectedItems([]);
  };

  const handleSelectAll = () => {
    setSelectedItems(items);
  };

  const handleSort = (sort: SortBy) => {
    setComparator((prev) => ({ sort, order: prev.sort === sort ? -1 * prev.order : 1 }));
  };

  const onDirClick = (dir: FileListItem) => {
    if (selectedItems.length > 0) {
      return;
    }
    setCurrentPath(dir.uri);
    onPathChange?.(dir.uri);
  };

  const onFileClick = (file: FileListItem) => {
    if (selectedItems.length > 0) {
      return;
    }
    onFileSelect?.(file.uri, file.groupId, file.serverId);
  };

  const handleItemClick = (item: FileListItem) =>
    hasSelectedItems ? handleSelectItem(item) : item.isDirectory ? onDirClick(item) : onFileClick(item);

  return {
    comparator,
    currentPath,
    items,
    isLoading: isGroupsLoading || isFilesLoading,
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
    selectedItems,
  };
};
