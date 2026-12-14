// Count visible results so a slower server never replaces rows that are already on screen.
export function getListState(visibleCount: number, fetching: boolean, loadingMore = false) {
  if (visibleCount === 0) return fetching || loadingMore ? 'loading' : 'empty';
  if (loadingMore) return 'loadingMore';
  return fetching ? 'refreshing' : 'ready';
}
