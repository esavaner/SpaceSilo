import type { ServerQueryError } from '@/hooks/useServerQueries';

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
