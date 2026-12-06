import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type FindGalleryImagesRequest, type GalleryImageResponse } from '@repo/shared/common';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { type ServerQueryError } from './useServerQueries';

export const GALLERY_PAGE_SIZE = 60;

export type GalleryFeedItem = GalleryImageResponse & { serverId: string };

type GalleryFeedRequest = Omit<FindGalleryImagesRequest, 'skip' | 'take'>;

type FeedState = {
  feedKey: string;
  pageCounts: Record<string, number>;
  targetCount: number;
};

const getItemDate = (item: Pick<GalleryImageResponse, 'capturedAt' | 'createdAt'>) =>
  +new Date(item.capturedAt ?? item.createdAt);

/** Newest first, matching the backend gallery order (capturedAt ?? createdAt desc, then id desc). */
export const compareGalleryItems = (
  left: Pick<GalleryImageResponse, 'id' | 'capturedAt' | 'createdAt'>,
  right: Pick<GalleryImageResponse, 'id' | 'capturedAt' | 'createdAt'>
) => getItemDate(right) - getItemDate(left) || right.id.localeCompare(left.id);

/**
 * Merges per-server gallery pages into one chronological feed.
 *
 * Every server is paged independently with fixed-size pages keyed `['gallery', serverId, request, page]`.
 * Items are only shown up to the "watermark": the oldest loaded item of each server that still has more
 * pages. Anything older could still be preceded by an unloaded item from that server, so it waits.
 * A failed server is dropped from the watermark so it never blocks the others.
 */
export const useGalleryFeed = ({
  enabled = true,
  servers,
  getRequest,
}: {
  enabled?: boolean;
  servers: ServerConnectionWithClient[];
  getRequest: (server: ServerConnectionWithClient) => GalleryFeedRequest;
}) => {
  const requests = servers.map((server) => ({ server, request: getRequest(server) }));
  const feedKey = JSON.stringify(requests.map(({ server, request }) => [server.id, request]));
  const [storedState, setState] = useState<FeedState>({ feedKey, pageCounts: {}, targetCount: GALLERY_PAGE_SIZE });
  const state =
    storedState.feedKey === feedKey ? storedState : { feedKey, pageCounts: {}, targetCount: GALLERY_PAGE_SIZE };
  const getPageCount = (serverId: string) => state.pageCounts[serverId] ?? 1;

  const entries = requests.flatMap(({ server, request }) =>
    Array.from({ length: getPageCount(server.id) }, (_, page) => ({ server, request, page }))
  );
  const results = useQueries({
    queries: entries.map(({ server, request, page }) => ({
      queryKey: ['gallery', server.id, request, page],
      queryFn: () =>
        server.client.gallery.findAll({ ...request, skip: page * GALLERY_PAGE_SIZE, take: GALLERY_PAGE_SIZE }),
      enabled,
    })),
  });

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
  const watermark = blockers
    .map((feed) => feed.items[feed.items.length - 1])
    .filter((item): item is GalleryFeedItem => Boolean(item))
    .sort(compareGalleryItems)[0];

  const seen = new Set<string>();
  const items = isBlockedByPending
    ? []
    : feeds
        .flatMap((feed) => feed.items)
        .filter((item) => {
          const key = `${item.serverId}:${item.id}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort(compareGalleryItems)
        .filter((item) => !watermark || compareGalleryItems(item, watermark) <= 0);

  const hasMore = blockers.length > 0;
  const isFetching = feeds.some((feed) => feed.isFetching);
  const needsMore = hasMore && items.length < state.targetCount;
  const nextServerId =
    enabled && needsMore && !isFetching && !isBlockedByPending
      ? blockers.find((feed) => feed.items[feed.items.length - 1] === watermark)?.server.id
      : undefined;

  useEffect(() => {
    if (!nextServerId) return;
    setState((current) => {
      const base = current.feedKey === feedKey ? current : { feedKey, pageCounts: {}, targetCount: GALLERY_PAGE_SIZE };
      return {
        ...base,
        pageCounts: { ...base.pageCounts, [nextServerId]: (base.pageCounts[nextServerId] ?? 1) + 1 },
      };
    });
  }, [feedKey, nextServerId, items.length]);

  const loadMore = () => {
    if (!hasMore || needsMore) return;
    setState({ ...state, targetCount: items.length + GALLERY_PAGE_SIZE });
  };

  const errors: ServerQueryError[] = feeds.flatMap((feed) =>
    feed.error ? [{ serverId: feed.server.id, label: feed.server.label, error: feed.error, refetch: feed.retry }] : []
  );

  return {
    items,
    errors,
    hasMore,
    isPending: items.length === 0 && feeds.some((feed) => feed.isPending),
    isLoadingMore: needsMore && items.length > 0,
    loadMore,
  };
};
