import { TRASH_PAGE_SIZE, type TrashPageResponse, type TrashSection } from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useServerContext } from '@/providers/ServerProvider';
import type { GroupListItem } from './useGroupList';
import { sortedGroupIds } from '../utils/list-state';
import { useServerQueries } from './useServerQueries';
import { observeServerMedia } from '../lib/device-media-refresh';

export function useTrashSection(
  section: TrashSection,
  groups: GroupListItem[],
  enabled: boolean,
  pageSize = TRASH_PAGE_SIZE
) {
  const { filteredServers } = useServerContext();
  // Keep the first visible item on screen when the gallery column count changes.
  const [{ offset, perPage, previous }, setPaging] = useState<{
    offset: number;
    perPage: number;
    previous?: (TrashPageResponse & { serverId: string })[];
  }>({ offset: 0, perPage: pageSize });
  const page = Math.floor(offset / perPage);
  const groupIds = sortedGroupIds(groups);
  const {
    data: loaded,
    errors,
    isLoading,
    isFetching,
  } = useServerQueries({
    resource: 'trash',
    enabled,
    servers: filteredServers.filter((server) => groupIds.has(server.id)),
    params: (server) => [section, server.client.account?.id, groupIds.get(server.id)!, page, perPage],
    queryFn: async (server) => {
      const accountId = server.client.account?.id;
      const observedAt = Date.now();
      const result = await server.client.trash.page({
        section,
        groupIds: groupIds.get(server.id)!,
        skip: page * perPage,
        take: perPage,
      });
      if (section === 'photos' && accountId && server.client.account?.id === accountId) {
        void observeServerMedia({ serverId: server.id, accountId }, observedAt, {
          items: result.items.flatMap((item) => item.gallery ?? []),
          trash: true,
        });
      }
      return [result];
    },
  });

  // Keep the section in place while the first response for a new page is pending.
  const data = isLoading && !loaded.length && previous ? previous : loaded;
  if (pageSize !== perPage) setPaging({ offset, perPage: pageSize, previous: data });
  const paginate = (page: number) => setPaging({ offset: page * perPage, perPage, previous: data });

  // One bounded page per server. A smaller source can finish before its peers.
  const totals = data.map((source) => source.counts.reduce((sum, item) => sum + item.count, 0));
  const largest = Math.max(0, ...totals);
  const last = Math.max(0, Math.ceil(largest / perPage) - 1);
  useEffect(() => {
    if (enabled && !isFetching && (data.length || !errors.length) && page > last)
      setPaging({ offset: last * perPage, perPage });
  }, [enabled, isFetching, data.length, errors.length, page, last, perPage]);

  const items = data
    .flatMap(({ items, serverId }) => items.map((item) => ({ ...item, serverId })))
    .sort((a, b) => +new Date(b.deletedAt) - +new Date(a.deletedAt));
  const counts = data.flatMap(({ counts, serverId }) => counts.map((count) => ({ ...count, serverId })));
  return {
    section,
    items,
    counts,
    errors,
    isLoading,
    isFetching,
    total: totals.reduce((sum, count) => sum + count, 0),
    pagination: { currentPage: page, perPage, totalCount: largest, paginate },
  };
}
