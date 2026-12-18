import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createTestRoot } from './react-root.mjs';
import { expect, it, vi } from 'vitest';
import { useGalleryFeed } from '../src/hooks/useGalleryFeed';

vi.mock('@/utils/gallery-feed-merge', () => vi.importActual('../src/utils/gallery-feed-merge'));

it('cancels the obsolete page request when the logged-in account changes', async () => {
  const client = new QueryClient();
  const root = createTestRoot(() => client.clear());
  const findAll = vi.fn(() => new Promise(() => {}));
  function Read({ account }) {
    const server = { id: 'server', client: { account: { id: account }, gallery: { findAll } } };
    useGalleryFeed({ servers: [server], getRequest: () => ({}) });
    return null;
  }
  const render = (account) =>
    act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Read, { account }))));
  await render('before');
  const first = findAll.mock.lastCall[1];
  expect(first.aborted).toBe(false);
  await render('after');
  expect(first.aborted).toBe(true);
  expect(findAll.mock.lastCall[1].aborted).toBe(false);
});

it('holds settled rows across slow offset pages, bounds overlap and drops late results on account change', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const root = createTestRoot(() => {
    client.clear();
    vi.useRealTimers();
  });
  const items = Array.from({ length: 60 }, (_, i) => ({ id: String(i), createdAt: new Date(100 - i) }));
  const delayed = Promise.withResolvers();
  const late = Promise.withResolvers();
  const findAll = vi
    .fn()
    .mockResolvedValueOnce({ items, hasMore: true })
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ items: [], hasMore: true })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ items: [{ id: 'new', createdAt: new Date(1) }], hasMore: false });
  const server = { id: 's', client: { account: { id: 'first' }, gallery: { findAll } } };
  let feed;
  function Read() {
    feed = useGalleryFeed({ servers: [server], getRequest: () => ({}), preserveWindow: true });
    return null;
  }
  const render = () =>
    act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Read))));
  const flush = () => act(async () => vi.advanceTimersByTimeAsync(10));
  await render();
  await flush();
  expect(feed.items).toHaveLength(60);
  await act(async () => {
    feed.loadMore();
    feed.loadMore();
  });
  expect(feed.isLoadingMore).toBe(true);
  expect(feed.items).toHaveLength(60);
  expect(findAll).toHaveBeenCalledTimes(2);
  delayed.resolve({ items: [items.at(-1), { id: 'older', createdAt: new Date(2) }], hasMore: true });
  await flush();
  await flush();
  expect(feed.items.map((item) => item.id)).toEqual([...items.map((item) => item.id), 'older']);
  expect(feed.paused).toBe(true);
  expect(findAll).toHaveBeenCalledTimes(3);
  await act(async () => feed.loadMore());
  server.client.account = { id: 'second' };
  await render();
  await flush();
  late.resolve({ items, hasMore: false });
  await flush();
  expect(feed.items.map((item) => item.id)).toEqual(['new']);
  expect(findAll.mock.calls.map(([request]) => request.skip)).toEqual([0, 60, 120, 180, 0]);
});
