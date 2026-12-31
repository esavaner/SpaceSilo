import { useCallback, useEffect, useMemo, useState } from 'react';
import { canEditShelf, isOwnPersonalShelf, useShelfList } from './useShelfList';
import { useServerPaging, useServerQueries } from './useServerQueries';
import type { FileSearchItem } from './useFileSearch';
import { useServerContext } from '@/providers/ServerProvider';
import { type FileSort } from '@repo/shared/common';
import { createFilePageMerger, FILE_PAGE_SIZE, getFileKey, type FileListItem } from '@/utils/file-pages';
import { getListState, mergeServerErrors, sortedShelfIds } from '@/utils/list-state';
import { shelfLabel, type ShelfLocation } from '../utils/shelf-transfers';

export { getFileKey, type FileListItem };

export type FileFolder = ShelfLocation & { path: string; label?: string };
export type FileView = {
  folder?: FileFolder;
  comparator?: FileSort;
  excludedShelfKeys?: string[];
};

type Props = {
  enabled?: boolean;
  initial?: FileView;
  onFileSelect?: (fileUri: string, shelfId: string, serverId: string) => void;
  directoriesOnly?: boolean;
};

export const useFileList = ({ enabled = true, initial, onFileSelect, directoriesOnly = false }: Props) => {
  const { servers, filteredServers } = useServerContext();
  const [folder, setFolder] = useState(initial?.folder);
  const currentPath = folder?.path ?? '';
  const scope = folder?.serverId;
  const queryServers = scope ? filteredServers.filter((server) => server.id === scope) : filteredServers;
  const {
    shelves,
    findShelf,
    shelfErrors,
    excludedShelfKeys,
    refetchShelves,
    handleToggleIncludedShelf,
    includedShelves,
    isShelfIncluded,
    isShelvesLoading,
    isShelvesFetching,
  } = useShelfList({
    enabled,
    serverScope: queryServers,
    initialExcludedShelfKeys: initial?.excludedShelfKeys,
    // Keep Home filters when browsing a single source or a server drops offline.
    pruneExcluded: false,
  });
  const [selectedKeys, setSelectedKeys] = useState(() => new Set<string>());
  const [comparator, setComparator] = useState<FileSort>(initial?.comparator ?? { sort: 'name', order: 1 });

  const sourceLabel = (source: ShelfLocation, badge = false) => {
    const shelf = findShelf(source);
    if (!shelf) return;
    if (badge && shelf.personal) {
      const server = servers.find((item) => item.id === source.serverId);
      if (isOwnPersonalShelf(shelf, server?.client.account?.id)) return servers.length > 1 ? server?.label : undefined;
    }
    return shelfLabel(shelf, shelves, servers);
  };

  const scopedShelves = folder ? shelves.filter((shelf) => shelf.id === folder.shelfId) : includedShelves;
  const shelfIdsByServer = sortedShelfIds(
    directoriesOnly ? scopedShelves.filter((shelf) => folder && canEditShelf(shelf)) : scopedShelves
  );
  // A slow shelf query resolving must not reset pages already read on another server.
  const listKey = JSON.stringify([
    currentPath,
    comparator,
    directoriesOnly,
    folder?.shelfId,
    queryServers.map((server) => [server.id, server.client.account?.id]),
    !folder && excludedShelfKeys,
  ]);
  const { pageCount, loadPage } = useServerPaging(listKey);

  useEffect(() => {
    setSelectedKeys(new Set());
  }, [listKey, enabled]);

  const {
    sources,
    isLoading: isFilesLoading,
    isFetching: isFilesFetching,
    errors: fileErrors,
    refetch: refetchFiles,
  } = useServerQueries({
    resource: 'files',
    servers: queryServers.filter((server) => shelfIdsByServer.has(server.id)),
    params: (server) => [
      currentPath,
      shelfIdsByServer.get(server.id),
      server.client.account?.id,
      comparator,
      directoriesOnly,
    ],
    pageCount,
    queryFn: (server, page) =>
      server.client.files.findAll({
        items: (shelfIdsByServer.get(server.id) ?? []).map((shelfId) => ({ shelfId, path: currentPath })),
        ...comparator,
        directoriesOnly,
        skip: page * FILE_PAGE_SIZE,
        take: FILE_PAGE_SIZE + 1,
      }),
    enabled,
  });

  const unavailable = Boolean(
    folder && !isShelvesLoading && (!scopedShelves.length || shelfErrors.length || sources[0]?.firstPageFailed)
  );
  const merge = useMemo(() => createFilePageMerger(comparator), [comparator]);
  const { items, next } = merge(unavailable ? [] : sources);
  const loadMore = () => {
    if (!enabled || !next) return;
    loadPage(next);
  };
  const keys = useMemo(() => items.map(getFileKey), [items]);
  const selectedItems = selectedKeys.size ? items.filter((_, i) => selectedKeys.has(keys[i])) : [];

  const hasSelectedItems = selectedItems.length > 0;
  const hasSelectedAll = items.length > 0 && selectedItems.length === items.length;

  const handlePathClick = (newPath: string) => {
    // The transfer picker stays inside its writable shelf even at the root.
    setFolder((current) => (current && (newPath || directoriesOnly) ? { ...current, path: newPath } : undefined));
  };

  const openFolder = (item: ShelfLocation & { uri: string }) =>
    setFolder({ serverId: item.serverId, shelfId: item.shelfId, path: item.uri, label: sourceLabel(item) });

  const select = useCallback((keys: string[], intent?: 'add') => {
    setSelectedKeys((previous) => {
      if (intent === 'add' && keys.every((key) => previous.has(key))) return previous;
      const next = new Set(previous);
      for (const key of keys) {
        if (intent === 'add' || !next.delete(key)) next.add(key);
      }
      return next;
    });
  }, []);

  const handleSort = (sort: FileSort['sort']) => {
    setComparator((prev) => ({ sort, order: prev.sort === sort && prev.order === 1 ? -1 : 1 }));
  };

  const openItem = (item: FileSearchItem) => {
    if (item.isDirectory) return openFolder(item);
    onFileSelect?.(item.uri, item.shelfId, item.serverId);
  };

  return {
    comparator,
    currentPath,
    folder: folder && { ...folder, label: sourceLabel(folder) ?? folder.label },
    openFolder,
    setFolder,
    findShelf,
    sourceLabel,
    sourceBadge: (source: ShelfLocation) => sourceLabel(source, true),
    unavailable,
    view: { folder, comparator, excludedShelfKeys },
    shelfIdsByServer,
    refetch: () => Promise.all([refetchShelves(), refetchFiles()]),
    items,
    listKey,
    loadMore,
    hasMore: Boolean(next),
    canAdd: !unavailable && (scopedShelves.some(canEditShelf) || (!folder && servers.some((server) => server.hidden))),
    isLoading: isShelvesLoading || isFilesLoading,
    listState: getListState(
      items.length,
      isShelvesFetching || isFilesFetching,
      sources.some((source) => source.isLoadingMore)
    ),
    serverErrors: mergeServerErrors(shelfErrors, fileErrors),
    shelves,
    select,
    openItem,
    handleClearSelection: () => setSelectedKeys(new Set()),
    handleToggleIncludedShelf,
    handlePathClick,
    handleSelectAll: () => setSelectedKeys(new Set(keys)),
    handleSort,
    hasSelectedAll,
    hasSelectedItems,
    isShelfIncluded,
    selectedKeys,
    selectedItems,
  };
};
