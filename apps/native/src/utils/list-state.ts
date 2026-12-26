import type { QueryClient } from '@tanstack/react-query';
import type { ServerQueryError } from '@/hooks/useServerQueries';
import { appendToGroup, trashSectionByKind, type TrashKind } from '@repo/shared/common';

export const fileLists = ['files', 'file-search', 'file-info', 'viewer-file', 'viewer-file-siblings'];
export const fileResources = [...fileLists, 'server-file-storage'];
export const galleryLists = ['gallery', 'albums', 'album-search'];
export const galleryResources = [...galleryLists, 'server-gallery-stats', 'media-info'];
const trashSources = { photos: galleryResources, files: fileResources, notes: ['notes'] };

export function invalidateServerQueries(client: QueryClient, serverId: string, resources: string[]) {
  return Promise.all(resources.map((resource) => client.invalidateQueries({ queryKey: [resource, serverId] })));
}

// Photos and albums share a page. Refresh each affected server and section once.
export function invalidateTrash(client: QueryClient, ...changes: { serverId: string; kind: TrashKind }[]) {
  const seen = new Set<string>();
  const pending: Promise<unknown>[] = [];
  for (const { serverId, kind } of changes) {
    const section = trashSectionByKind[kind];
    const key = serverId + ':' + section;
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(
      client.invalidateQueries({ queryKey: ['trash', serverId, section] }),
      invalidateServerQueries(client, serverId, trashSources[section])
    );
  }
  return Promise.all(pending);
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

// A shelf's position in the UI should not change the query key.
export function sortedShelfIds(shelves: { serverId: string; id: string }[]) {
  const ids = idsByServer(shelves);
  for (const values of ids.values()) values.sort();
  return ids;
}
