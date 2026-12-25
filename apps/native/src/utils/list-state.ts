import type { QueryClient } from '@tanstack/react-query';
import type { ServerQueryError } from '@/hooks/useServerQueries';
import { appendToGroup } from '@repo/shared/common';

export const fileResources = ['files', 'file-search', 'server-file-storage'];
export const galleryLists = ['gallery', 'albums', 'album-search'];
export const galleryResources = [...galleryLists, 'server-gallery-stats', 'media-info'];
export const galleryTrashResources = [...galleryResources, 'trash'];

export function invalidateServerQueries(client: QueryClient, serverId: string, resources: string[]) {
  for (const resource of resources) void client.invalidateQueries({ queryKey: [resource, serverId] });
}

// Count visible results so a slower server never replaces rows that are already on screen.
export function getListState(visibleCount: number, fetching: boolean, loadingMore = false) {
  if (visibleCount === 0) return fetching || loadingMore ? 'loading' : 'empty';
  if (loadingMore) return 'loadingMore';
  return fetching ? 'refreshing' : 'ready';
}

export function mergeServerErrors(...sources: ServerQueryError[][]) {
  const errors = new Map<string, ServerQueryError>();
  for (const error of sources.flat()) {
    if (!errors.has(error.serverId)) errors.set(error.serverId, error);
  }
  return [...errors.values()];
}

export function idsByServer(items: { serverId: string; id: string }[]) {
  const result = new Map<string, string[]>();
  for (const { serverId, id } of items) appendToGroup(result, serverId, id);
  return result;
}

// A group's position in the UI should not change the query key.
export function sortedGroupIds(groups: { serverId: string; id: string }[]) {
  const ids = idsByServer(groups);
  for (const values of ids.values()) values.sort();
  return ids;
}
