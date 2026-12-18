import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { GALLERY_PAGE_SIZE, type FindGalleryImagesRequest, type GalleryImageResponse } from '@repo/shared/common';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { type ServerQueryError } from './useServerQueries';
import { compareMixedItems, newestGalleryBoundary, refreshPendingThumbnails } from '@/utils/gallery-feed-merge';
import { observeServerMedia } from '../lib/device-media-refresh';

export type GalleryFeedItem = GalleryImageResponse & { serverId: string };

type GalleryFeedRequest = Omit<FindGalleryImagesRequest, 'skip' | 'take'>;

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
 * The mixed grid needs all loaded IDs for pairing and controls its own page budget.
 * A server without a first page or with a failed request never gates another source.
 */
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
  const settled = useRef(new Map<string, GalleryFeedItem[]>());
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
      fetchPage(server, { ...request, skip: page * GALLERY_PAGE_SIZE, take: GALLERY_PAGE_SIZE }, signal),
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
          (itemIds) => fetchPage(server, { ...request, itemIds, take: itemIds.length }, signal)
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

  const feeds = requests.map(({ server, request }) => {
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
    // Keep each server's offset pages together during a background refetch.
    // A slow second connection must not freeze the first one's new pages.
    const key = JSON.stringify([server.id, server.client.account?.id, request]);
    const previous =
      mixed && !failed.length && serverResults.some((result) => result.isRefetching)
        ? settled.current.get(key)
        : undefined;

    return {
      server,
      key,
      items: previous ?? items,
      isComplete,
      isError: failed.length > 0,
      error: failed[0]?.error ?? null,
      isPending: !serverResults[0]?.data && failed.length === 0,
      isFetching: serverResults.some((result) => result.isFetching),
      retry: () => failed.forEach((result) => void result.refetch()),
    };
  });

  useEffect(() => {
    settled.current = new Map(feeds.map((feed) => [feed.key, feed.items]));
  }, [feeds]);
  // Servers that can still contribute older items limit how far the merged feed may be shown.
  const blockers = feeds.filter((feed) => !feed.isComplete && !feed.isError && !feed.isPending);
  const boundary = newestGalleryBoundary(
    blockers.map((feed) => ({ id: feed.server.id, item: feed.items.at(-1), feed }))
  );
  const next = boundary?.feed;
  const watermark = boundary?.item;

  const seen = new Set<string>();
  const items = feeds
    .flatMap((feed) => feed.items)
    .filter((item) => {
      const key = `${item.serverId}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(compareMixedItems)
    .filter((item) => mixed || !watermark || compareMixedItems(item, watermark) <= 0);

  const hasMore = !!next;
  const isFetching = feeds.some((feed) => feed.isFetching);
  const needsMore = !mixed && hasMore && items.length < state.targetCount;
  const paused = needsMore && !next.isFetching && state.remaining === 0;
  const nextServerId = enabled && needsMore && !paused && !next.isFetching ? next.server.id : undefined;

  useEffect(() => {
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
    if (mixed) {
      if (next.isFetching) return;
      const id = next.server.id;
      setState({ ...state, pageCounts: { ...state.pageCounts, [id]: getPageCount(id) + 1 } });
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
