import { useCallback, useEffect, useState } from 'react';
import { canEditGroup, isOwnPersonalGroup, useGroupList } from './useGroupList';
import { useServerQueries } from './useServerQueries';
import { useServerContext } from '@/providers/ServerProvider';
import { type FileSort } from '@repo/shared/common';
import { FILE_PAGE_SIZE, getFileKey, mergeFilePages, type FileListItem } from '@/utils/file-pages';
import { getListState, mergeServerErrors } from '@/utils/list-state';
import { groupLabel } from '../utils/group-transfers';

export { getFileKey, type FileListItem };

type FileSource = Pick<FileListItem, 'serverId' | 'groupId'>;
export type FileFolder = FileSource & { path: string; label?: string };
export type FileView = {
  folder?: FileFolder;
  comparator?: FileSort;
  excludedGroupKeys?: string[];
};

type Props = {
  enabled?: boolean;
  initial?: FileView;
  onFileSelect?: (fileUri: string, groupId: string, serverId: string) => void;
  directoriesOnly?: boolean;
  serverId?: string;
};

export const useFileList = ({ enabled = true, initial, onFileSelect, directoriesOnly = false, serverId }: Props) => {
  const { servers, filteredServers } = useServerContext();
  const [folder, setFolder] = useState(initial?.folder);
  const currentPath = folder?.path ?? '';
  const scope = folder?.serverId ?? serverId;
  const queryServers = scope ? filteredServers.filter((server) => server.id === scope) : filteredServers;
  const {
    groups,
    groupErrors,
    excludedGroupKeys,
    refetchGroups,
    handleToggleIncludedGroup,
    includedGroups,
    isGroupIncluded,
    isGroupsLoading,
    isGroupsFetching,
  } = useGroupList({
    enabled,
    serverScope: queryServers,
    initialExcludedGroupKeys: initial?.excludedGroupKeys,
    // Keep Home filters when browsing a single source or a server drops offline.
    pruneExcluded: false,
  });
  const [selectedKeys, setSelectedKeys] = useState(() => new Set<string>());
  const [comparator, setComparator] = useState<FileSort>(initial?.comparator ?? { sort: 'name', order: 1 });

  const findGroup = ({ serverId, groupId }: FileSource) =>
    groups.find((item) => item.serverId === serverId && item.id === groupId);

  const sourceLabel = (source: FileSource, badge = false) => {
    const server = servers.find((item) => item.id === source.serverId);
    const group = findGroup(source);
    if (!server || !group) return;
    const showServer = servers.length > 1;
    if (badge && isOwnPersonalGroup(group, server.client.account?.id)) return showServer ? server.label : undefined;
    const name = groupLabel(group, groups);
    return showServer ? `${server.label} · ${name}` : name;
  };

  const scopedGroups = folder ? groups.filter((group) => group.id === folder.groupId) : includedGroups;
  const groupIdsByServer = new Map<string, string[]>();
  for (const group of scopedGroups) {
    if (directoriesOnly && (!folder || !canEditGroup(group))) continue;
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
    folder?.groupId,
    queryServers.map((server) => [server.id, server.client.account?.id]),
    !folder && excludedGroupKeys,
  ]);
  const [paging, setPaging] = useState<{ key: string; counts: Record<string, number> }>({ key: listKey, counts: {} });
  const counts = paging.key === listKey ? paging.counts : {};

  useEffect(() => {
    setSelectedKeys(new Set());
    setPaging({ key: listKey, counts: {} });
  }, [listKey]);

  useEffect(() => {
    if (!enabled) setSelectedKeys(new Set());
  }, [enabled]);

  const {
    sources,
    isLoading: isFilesLoading,
    isFetching: isFilesFetching,
    errors: fileErrors,
    refetch: refetchFiles,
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

  const unavailable = Boolean(
    folder && !isGroupsLoading && (!scopedGroups.length || groupErrors.length || sources[0]?.firstPageFailed)
  );
  const { items, next } = mergeFilePages(unavailable ? [] : sources, comparator);
  const loadMore = () => {
    if (!enabled || !next) return;
    setPaging({ key: listKey, counts: { ...counts, [next.serverId]: next.page + 1 } });
  };
  const selectedItems = items.filter((item) => selectedKeys.has(getFileKey(item)));

  const hasSelectedItems = selectedItems.length > 0;
  const hasSelectedAll = items.length > 0 && selectedItems.length === items.length;

  const handlePathClick = (newPath: string) => {
    // The transfer picker stays inside its writable group even at the root.
    setFolder((current) => (current && (newPath || directoriesOnly) ? { ...current, path: newPath } : undefined));
  };

  const openFolder = (item: FileSource & { uri: string }) =>
    setFolder({ serverId: item.serverId, groupId: item.groupId, path: item.uri, label: sourceLabel(item) });

  const handleSelectItem = useCallback((item: FileListItem) => {
    const itemKey = getFileKey(item);
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      if (!next.delete(itemKey)) next.add(itemKey);
      return next;
    });
  }, []);

  const addToSelection = useCallback((keys: string[]) => {
    setSelectedKeys((previous) => {
      if (keys.every((key) => previous.has(key))) return previous;
      const next = new Set(previous);
      for (const key of keys) next.add(key);
      return next;
    });
  }, []);

  const handleClearSelection = () => {
    setSelectedKeys(new Set());
  };

  const handleSelectAll = () => {
    setSelectedKeys(new Set(items.map(getFileKey)));
  };

  const handleSort = (sort: FileSort['sort']) => {
    setComparator((prev) => ({ sort, order: prev.sort === sort && prev.order === 1 ? -1 : 1 }));
  };

  const handleItemClick = (item: FileListItem, toggleOnly = false) => {
    if (toggleOnly || hasSelectedItems) return handleSelectItem(item);
    if (item.isDirectory) return openFolder(item);
    onFileSelect?.(item.uri, item.groupId, item.serverId);
  };

  return {
    comparator,
    currentPath,
    folder: folder && { ...folder, label: sourceLabel(folder) ?? folder.label },
    openFolder,
    findGroup,
    sourceLabel,
    sourceBadge: (source: FileSource) => sourceLabel(source, true),
    unavailable,
    view: { folder, comparator, excludedGroupKeys },
    groupIdsByServer,
    refetch: () => Promise.all([refetchGroups(), refetchFiles()]),
    items,
    listKey,
    loadMore,
    hasMore: Boolean(next),
    canAdd: !unavailable && (scopedGroups.some(canEditGroup) || (!folder && servers.some((server) => server.hidden))),
    isLoading: isGroupsLoading || isFilesLoading,
    listState: getListState(
      items.length,
      isGroupsFetching || isFilesFetching,
      sources.some((source) => source.isLoadingMore)
    ),
    serverErrors: mergeServerErrors(groupErrors, fileErrors),
    groups,
    addToSelection,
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
