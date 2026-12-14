import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useGalleryFeed } from '../src/hooks/useGalleryFeed';

vi.mock('@/utils/gallery-feed-merge', () => vi.importActual('../src/utils/gallery-feed-merge'));

it('holds settled rows across slow offset pages, bounds overlap and drops late results on account change', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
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
