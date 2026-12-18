import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  compareNewest,
  GALLERY_PAGE_SIZE,
  type FindGalleryImagesRequest,
  type GalleryImageResponse,
} from '@repo/shared/common';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { type ServerQueryError } from './useServerQueries';
import { refreshPendingThumbnails } from '@/utils/gallery-feed-merge';

export type GalleryFeedItem = GalleryImageResponse & { serverId: string };

type GalleryFeedRequest = Omit<FindGalleryImagesRequest, 'skip' | 'take'>;

type FeedState = {
  feedKey: string;
  pageCounts: Record<string, number>;
  targetCount: number;
  remaining: number;
};

// Allow an overlapping offset page to be filled in, but never chase a
// repeating or empty result indefinitely without another user request.
const PAGE_LIMIT = 2;
const initialFeed = (feedKey: string): FeedState => ({
  feedKey,
  pageCounts: {},
  targetCount: GALLERY_PAGE_SIZE,
  remaining: PAGE_LIMIT,
});

/**
 * Merges per-server gallery pages into one chronological feed.
 *
 * Every server is paged independently with fixed-size pages keyed `['gallery', serverId, accountId, request, page]`.
 * Items are only shown up to the "watermark": the oldest loaded item of each server that still has more
 * pages. Anything older could still be preceded by an unloaded item from that server, so it waits.
 * A failed server is dropped from the watermark so it never blocks the others.
 */
export const useGalleryFeed = ({
  enabled = true,
  preserveWindow = false,
  servers,
  getRequest,
}: {
  enabled?: boolean;
  preserveWindow?: boolean;
  servers: ServerConnectionWithClient[];
  getRequest: (server: ServerConnectionWithClient) => GalleryFeedRequest;
}) => {
  const requests = servers.map((server) => ({ server, request: getRequest(server) }));
  const feedKey = JSON.stringify(
    requests.map(({ server, request }) => [server.id, server.client.account?.id, request])
  );
  const settled = useRef<{ feedKey: string; items: GalleryFeedItem[] } | null>(null);
  const [storedState, setState] = useState(() => initialFeed(feedKey));
  const state = storedState.feedKey === feedKey ? storedState : initialFeed(feedKey);
  const getPageCount = (serverId: string) => state.pageCounts[serverId] ?? 1;

  const entries = requests.flatMap(({ server, request }) =>
    Array.from({ length: getPageCount(server.id) }, (_, page) => ({ server, request, page }))
  );
  const client = useQueryClient();
  const queries = entries.map(({ server, request, page }) => ({
    queryKey: ['gallery', server.id, server.client.account?.id, request, page] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      server.client.gallery.findAll({ ...request, skip: page * GALLERY_PAGE_SIZE, take: GALLERY_PAGE_SIZE }, signal),
    networkMode: 'always' as const,
    enabled,
  }));
  const results = useQueries({ queries });

  // Refresh only pending IDs, scoped to the same account and page. A late response
  // cannot replace a page refreshed by upload, navigation or an account change.
  const pages = useRef({ entries, queries });
  pages.current = { entries, queries };
  const pending = enabled && results.some((result) => result.data?.items.some((item) => item.thumbnailPending));
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const { entries, queries } = pages.current;
      for (const [index, { server, request }] of entries.entries()) {
        if (signal.aborted) return;
        const key = queries[index].queryKey;
        await refreshPendingThumbnails(
          client,
          key,
          () => !signal.aborted && server.client.account?.id === key[2],
          (itemIds) => server.client.gallery.findAll({ ...request, itemIds, take: itemIds.length }, signal)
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

  const feeds = servers.map((server) => {
    const serverResults = results.filter((_, index) => entries[index]?.server.id === server.id);
    const items: GalleryFeedItem[] = [];
    let isComplete = false;

    for (const result of serverResults) {
      if (!result.data) break;
      items.push(...result.data.items.map((item) => ({ ...item, serverId: server.id })));
      if (!result.data.hasMore) {
        isComplete = true;
        break;
      }
    }

    const failed = serverResults.filter((result) => result.isError);

    return {
      server,
      items,
      isComplete,
      isError: failed.length > 0,
      error: failed[0]?.error ?? null,
      isPending: !serverResults[0]?.data && failed.length === 0,
      isFetching: serverResults.some((result) => result.isFetching),
      retry: () => failed.forEach((result) => void result.refetch()),
    };
  });

  // Servers that can still contribute older items limit how far the merged feed may be shown.
  const blockers = feeds.filter((feed) => !feed.isComplete && !feed.isError);
  const isBlockedByPending = blockers.some((feed) => feed.isPending);
  const empty = blockers.find((feed) => !feed.items.length);
  const watermark = blockers
    .map((feed) => feed.items[feed.items.length - 1])
    .filter((item): item is GalleryFeedItem => Boolean(item))
    .sort(compareNewest)[0];

  const seen = new Set<string>();
  const items = empty
    ? []
    : feeds
        .flatMap((feed) => feed.items)
        .filter((item) => {
          const key = `${item.serverId}:${item.id}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort(compareNewest)
        .filter((item) => !watermark || compareNewest(item, watermark) <= 0);

  const hasMore = blockers.length > 0;
  const isFetching = feeds.some((feed) => feed.isFetching);
  // Offset pages can finish out of order. Publish a coherent replacement after inserts
  // have pushed the previous window's last requested row into the next page.
  const previous =
    preserveWindow && settled.current?.feedKey === feedKey && !feeds.some((feed) => feed.isError)
      ? settled.current.items
      : undefined;
  const boundary = previous?.[Math.min(state.targetCount, previous.length) - 1];
  const shifted = Boolean(boundary && watermark && compareNewest(watermark, boundary) < 0);
  const needsMore = hasMore && (items.length < state.targetCount || shifted);
  const paused = needsMore && !isFetching && state.remaining === 0;
  const holding = enabled && previous?.length && (isFetching || shifted);
  useEffect(() => {
    if (!holding) settled.current = preserveWindow ? { feedKey, items } : null;
  }, [feedKey, holding, items, preserveWindow]);
  const nextServerId =
    enabled && needsMore && !paused && !isFetching && !isBlockedByPending
      ? (empty ?? blockers.find((feed) => feed.items[feed.items.length - 1] === watermark))?.server.id
      : undefined;

  useEffect(() => {
    // A later upload refresh may shift the settled boundary again.
    if (!needsMore && !isFetching && state.remaining !== PAGE_LIMIT) {
      setState({ ...state, remaining: PAGE_LIMIT });
      return;
    }
    if (!nextServerId) return;
    setState({
      ...state,
      remaining: state.remaining - 1,
      pageCounts: { ...state.pageCounts, [nextServerId]: (state.pageCounts[nextServerId] ?? 1) + 1 },
    });
  }, [isFetching, needsMore, nextServerId, state]);

  const loadMore = () => {
    if (!hasMore || (needsMore && !paused)) return;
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
    items: holding ? previous : items,
    errors,
    hasMore,
    isFetching,
    isPending: items.length === 0 && feeds.some((feed) => feed.isPending),
    isLoadingMore: needsMore && !paused,
    loadMore,
  };
};
