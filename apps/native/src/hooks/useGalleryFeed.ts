import { InfiniteQueryObserver, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  GALLERY_PAGE_SIZE,
  type FindGalleryImagesRequest,
  type GalleryImagePageResponse,
  type GalleryImageResponse,
} from '@repo/shared/common';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { type ServerQueryError } from './useServerQueries';
import {
  compareMixedItems,
  galleryItemKey,
  newestGalleryBoundary,
  refreshPendingThumbnails,
} from '@/utils/gallery-feed-merge';
import { observeServerMedia } from '../lib/device-media-refresh';

type GalleryFeedRequest = Omit<FindGalleryImagesRequest, 'cursor' | 'take'>;

async function fetchPage(server: ServerConnectionWithClient, request: FindGalleryImagesRequest, signal: AbortSignal) {
  const accountId = server.client.account?.id;
  const observedAt = Date.now();
  const page = await server.client.gallery.findAll(request, signal);
  if (accountId && !signal.aborted && server.client.account?.id === accountId) {
    void observeServerMedia({ serverId: server.id, accountId }, observedAt, {
      items: page.items,
      trash: request.trash,
    });
  }
  return page;
}

type FeedState = {
  feedKey: string;
  targetCount: number;
  remaining: number;
};

// Allow a sparse or overlapping page to be filled in, but never chase a
// repeating or empty result indefinitely without another user request.
const PAGE_LIMIT = 2;
const initialFeed = (feedKey: string): FeedState => ({
  feedKey,
  targetCount: GALLERY_PAGE_SIZE,
  remaining: PAGE_LIMIT,
});

type GalleryPage = GalleryImagePageResponse & { boundary?: GalleryImageResponse };

function galleryQuery(server: ServerConnectionWithClient, request: GalleryFeedRequest, enabled: boolean) {
  return {
    queryKey: ['gallery', server.id, server.client.account?.id, request] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({
      signal,
      pageParam,
    }: {
      signal: AbortSignal;
      pageParam: string | undefined;
    }): Promise<GalleryPage> => {
      const page = await fetchPage(server, { ...request, cursor: pageParam, take: GALLERY_PAGE_SIZE }, signal);
      // A pending-thumbnail poll can remove the last visible row. Keep the raw boundary.
      return { ...page, boundary: page.items.at(-1) };
    },
    getNextPageParam: (page: GalleryPage) => (page.hasMore ? page.nextCursor : undefined),
    networkMode: 'always' as const,
    enabled,
  };
}

// The visible server count is dynamic. Subscribe to one infinite query per server
// so a refresh atomically replaces its pages using fresh cursors from the head.
function observeFeeds(client: QueryClient, queries: ReturnType<typeof galleryQuery>[]) {
  const observers = queries.map((options) => new InfiniteQueryObserver(client, options));
  let snapshot = observers.map((observer) => observer.getCurrentResult());
  return {
    observers,
    subscribe(notify: () => void) {
      const unsubscribe = observers.map((observer) => observer.subscribe(notify));
      return () => unsubscribe.forEach((stop) => stop());
    },
    getSnapshot() {
      if (observers.some((observer, index) => observer.getCurrentResult() !== snapshot[index])) {
        snapshot = observers.map((observer) => observer.getCurrentResult());
      }
      return snapshot;
    },
  };
}

export const useGalleryFeed = ({
  enabled = true,
  mixed = false,
  servers,
  getRequest,
}: {
  enabled?: boolean;
  mixed?: boolean;
  servers: ServerConnectionWithClient[];
  getRequest: (server: ServerConnectionWithClient) => GalleryFeedRequest;
}) => {
  const requests = servers.map((server) => ({ server, request: getRequest(server) }));
  const feedKey = JSON.stringify([
    mixed,
    ...requests.map(({ server, request }) => [server.id, server.client.account?.id, request]),
  ]);
  const [storedState, setState] = useState(() => initialFeed(feedKey));
  const state = storedState.feedKey === feedKey ? storedState : initialFeed(feedKey);
  const client = useQueryClient();
  const queries = requests.map(({ server, request }) => galleryQuery(server, request, enabled));
  const store = useMemo(() => observeFeeds(client, queries), [client, feedKey]);
  const results = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    store.observers.forEach((observer, index) => observer.setOptions(queries[index]));
  }, [store, queries]);

  // Refresh only pending IDs, scoped to the same account and page. A late response
  // cannot replace a page refreshed by upload, navigation or an account change.
  const pages = useRef({ requests, queries });
  pages.current = { requests, queries };
  const pending =
    enabled &&
    results.some((result) => result.data?.pages.some((page) => page.items.some((item) => item.thumbnailPending)));
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const { requests, queries } = pages.current;
      for (const [index, { server, request }] of requests.entries()) {
        if (signal.aborted) return;
        const key = queries[index].queryKey;
        await refreshPendingThumbnails(
          client,
          key,
          () => !signal.aborted && server.client.account?.id === key[2],
          // The same ID can identify both a photo and an album.
          (itemIds) => fetchPage(server, { ...request, itemIds, take: itemIds.length * 2 }, signal)
        );
      }
      if (!signal.aborted) timer = setTimeout(refresh, 2000);
    };
    timer = setTimeout(refresh, 1500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, feedKey, pending]);

  // Changing the selection leaves the query snapshot intact. Avoid rebuilding
  // and sorting every loaded page on each tile crossed by the pointer.
  const { feeds, items, next, watermark } = useMemo(() => {
    const feeds = servers.map((server, index) => {
      const result = results[index];
      const pages = result.data?.pages ?? [];
      const last = pages.at(-1)?.boundary;
      const load = () => void result.fetchNextPage({ cancelRefetch: false });
      return {
        server,
        items: pages.flatMap((page) => page.items.map((item) => ({ ...item, serverId: server.id }))),
        boundary: last && { ...last, serverId: server.id },
        isComplete: !result.hasNextPage,
        isError: result.isError,
        error: result.error,
        isPending: result.isPending,
        isFetching: result.isFetching,
        load,
        retry: result.isFetchNextPageError ? load : () => void result.refetch(),
      };
    });

    // Servers that can still contribute older items limit how far the merged feed may be shown.
    const blockers = feeds.filter((feed) => !feed.isComplete && !feed.isError && !feed.isPending);
    const boundary = newestGalleryBoundary(blockers.map((feed) => ({ id: feed.server.id, item: feed.boundary, feed })));
    const next = boundary?.feed;
    const watermark = boundary?.item;

    const seen = new Set<string>();
    const items = feeds
      .flatMap((feed) => feed.items)
      .filter((item) => {
        const key = galleryItemKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort(compareMixedItems)
      .filter((item) => mixed || !watermark || compareMixedItems(item, watermark) <= 0);
    return { feeds, items, next, watermark };
  }, [mixed, results, servers]);

  const hasMore = !!next;
  const isFetching = feeds.some((feed) => feed.isFetching);
  const needsMore = !mixed && hasMore && items.length < state.targetCount;
  const paused = needsMore && !next.isFetching && state.remaining === 0;
  useEffect(() => {
    if (!needsMore && !isFetching && state.remaining !== PAGE_LIMIT) {
      setState({ ...state, remaining: PAGE_LIMIT });
      return;
    }
    if (!enabled || !needsMore || paused || next.isFetching) return;
    next.load();
    setState({ ...state, remaining: state.remaining - 1 });
  }, [enabled, isFetching, needsMore, next, paused, state]);

  const loadMore = () => {
    if (!enabled || !hasMore || (needsMore && !paused)) return;
    if (mixed) {
      if (!next.isFetching) next.load();
      return;
    }
    setState({ ...state, targetCount: items.length + GALLERY_PAGE_SIZE, remaining: PAGE_LIMIT });
  };

  const errors: ServerQueryError[] = feeds.flatMap((feed) =>
    feed.error
      ? [
          {
            resource: 'gallery',
            serverId: feed.server.id,
            label: feed.server.label,
            error: feed.error,
            refetch: feed.retry,
          },
        ]
      : []
  );

  return {
    feedKey,
    paused,
    items,
    boundary: watermark ?? null,
    errors,
    hasMore,
    isFetching,
    isPending: items.length === 0 && feeds.some((feed) => feed.isPending),
    isLoadingMore: mixed ? Boolean(next?.isFetching) : needsMore && !paused,
    loadMore,
  };
};
