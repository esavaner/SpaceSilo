import { act, createElement } from 'react';
import { createQueryRoot } from './query-root.mjs';
import { expect, it, vi } from 'vitest';
import { mergeGalleryPairs } from '../src/utils/gallery-feed-merge';
import { useGalleryFeed } from '../src/hooks/useGalleryFeed';

vi.mock('@/lib/device-media-refresh', () => ({ observeServerMedia: vi.fn() }));

it('keeps the head usable during indexing and aborts outdated direct reads on reversal and account switch', async () => {
  const { render: mountView } = createQueryRoot({ fakeTimers: true });
  const index = Promise.withResolvers();
  const timeline = vi.fn(() => index.promise);
  const photo = (id) => ({ id, createdAt: new Date(2), groupId: 'g', type: 'photo' });
  const findAll = vi.fn(async ({ itemIds }) => {
    if (!itemIds) return { items: [photo('head')], hasMore: true, nextCursor: 'forward' };
    if (itemIds.includes('pause')) return new Promise(() => {});
    return { items: itemIds.map(photo), hasMore: false };
  });
  const server = { id: 's', client: { account: { id: 'a' }, gallery: { findAll, timeline } } };
  const servers = [server];
  const getRequest = () => ({ excludedGroupIds: ['excluded'] });
  let feed;
  function Read({ id }) {
    feed = useGalleryFeed({
      servers,
      getRequest,
      indexed: true,
      wanted: id && new Map([['s', [[{ id, type: 'photo' }]]]]),
    });
    return null;
  }
  const render = async (id) => {
    await act(async () => mountView(createElement(Read, { id })));
    await act(async () => vi.advanceTimersByTimeAsync(20));
  };
  await render();
  expect(feed.items.map((row) => row.id)).toEqual(['head']);
  expect(timeline.mock.lastCall[0]).toEqual(getRequest());
  index.resolve([{ groupId: 'g', type: 'photo', ids: ['head', 'old', 'pause'], dates: [2, 1, 0] }]);
  await act(async () => vi.advanceTimersByTimeAsync(20));
  expect(feed.positions.map((row) => row.id)).toEqual(['head', 'old', 'pause']);
  await render('pause');
  const late = findAll.mock.lastCall[1];
  await render('old');
  expect(late.aborted).toBe(true);
  expect(feed.items.map((row) => row.id)).toEqual(['head', 'old']);
  expect(findAll.mock.lastCall[0]).toMatchObject({ ...getRequest(), itemIds: ['old'] });
  expect(findAll.mock.calls.every(([request]) => !request.cursor)).toBe(true);
  await render('pause');
  const obsolete = findAll.mock.lastCall[1];
  server.client.account = { id: 'b' };
  await render();
  expect(obsolete.aborted).toBe(true);
  expect(feed.items.map((row) => row.id)).toEqual(['head']);
});

it('polls only pending thumbnails in a deep window and stops after they are ready', async () => {
  const { render } = createQueryRoot({ fakeTimers: true });
  const photo = (id) => ({ id, type: 'photo', groupId: 'g', createdAt: new Date(2) });
  const rows = Array.from({ length: 60 }, (_, i) => photo(String(i)));
  const findAll = vi.fn(async ({ itemIds }) => {
    if (!itemIds) return { items: [photo('head')], hasMore: true, nextCursor: 'forward' };
    if (itemIds.length === 1)
      return { items: [{ ...photo('0'), thumbnailPath: '/ready', thumbnailVersion: 'new' }], hasMore: false };
    return { items: [{ ...rows[0], thumbnailPending: true }, ...rows.slice(1)], hasMore: false };
  });
  const timeline = vi.fn(async () => []);
  const server = { id: 's', client: { account: { id: 'a' }, gallery: { findAll, timeline } } };
  let feed;
  function Read() {
    feed = useGalleryFeed({
      servers: [server],
      getRequest: () => ({ parentAlbumId: 'album' }),
      indexed: true,
      wanted: new Map([['s', [rows]]]),
    });
    return null;
  }
  await act(async () => render(createElement(Read)));
  await act(async () => vi.advanceTimersByTimeAsync(20));
  await act(async () => vi.advanceTimersByTimeAsync(20));
  expect(feed.items).toHaveLength(61);
  expect(feed.items[1].thumbnailPending).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(2100));
  expect(findAll.mock.lastCall[0]).toEqual({ parentAlbumId: 'album', itemIds: ['0'], take: 2 });
  expect(feed.items[1]).toMatchObject({ thumbnailPath: '/ready', thumbnailVersion: 'new', thumbnailPending: false });
  expect(feed.items.map((row) => row.id)).toEqual(['head', ...rows.map((row) => row.id)]);
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(findAll).toHaveBeenCalledTimes(3);
  expect(timeline).toHaveBeenCalledOnce();
});

it('abandons pending-thumbnail reads after scrolling away from a window', async () => {
  const { render, client } = createQueryRoot({ fakeTimers: true });
  const late = Promise.withResolvers();
  const pending = { id: 'old', type: 'photo', groupId: 'group', thumbnailPending: true };
  const findAll = vi
    .fn()
    .mockResolvedValueOnce({ items: [], hasMore: true, nextCursor: 'more' })
    .mockResolvedValueOnce({ items: [pending], hasMore: false })
    .mockReturnValueOnce(late.promise);
  const server = { id: 's', client: { account: { id: 'a' }, gallery: { findAll, timeline: async () => [] } } };
  function Read({ show }) {
    useGalleryFeed({
      servers: [server],
      indexed: true,
      getRequest: () => ({}),
      wanted: show ? new Map([['s', [[pending]]]]) : undefined,
    });
    return null;
  }
  await act(async () => render(createElement(Read, { show: true })));
  await act(async () => vi.advanceTimersByTimeAsync(20));
  await act(async () => vi.advanceTimersByTimeAsync(20));
  await act(async () => vi.advanceTimersByTimeAsync(2100));
  expect(findAll).toHaveBeenCalledTimes(3);
  const signal = findAll.mock.lastCall[1];
  await act(async () => render(createElement(Read, { show: false })));
  expect(signal.aborted).toBe(true);
  await act(async () => late.resolve({ items: [], hasMore: false }));
  expect(client.getQueryData(['gallery', 's', 'a', {}, 'window', ['old']]).items).toEqual([pending]);
});

it('cancels the obsolete page request when the logged-in account changes', async () => {
  const { render: mountView } = createQueryRoot();
  const findAll = vi.fn(() => new Promise(() => {}));
  function Read({ account }) {
    const server = { id: 'server', client: { account: { id: account }, gallery: { findAll } } };
    useGalleryFeed({ servers: [server], getRequest: () => ({}) });
    return null;
  }
  const render = (account) => act(async () => mountView(createElement(Read, { account })));
  await render('before');
  const first = findAll.mock.lastCall[1];
  expect(first.aborted).toBe(false);
  await render('after');
  expect(first.aborted).toBe(true);
  expect(findAll.mock.lastCall[1].aborted).toBe(false);
});

it('holds settled rows across slow cursor pages, bounds overlap and drops late results on account change', async () => {
  const { render: mountView } = createQueryRoot({ fakeTimers: true });
  const items = Array.from({ length: 60 }, (_, i) => ({ id: String(i), createdAt: new Date(100 - i) }));
  const delayed = Promise.withResolvers();
  const late = Promise.withResolvers();
  const findAll = vi
    .fn()
    .mockResolvedValueOnce({ items, hasMore: true, nextCursor: 'first' })
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ items: [], hasMore: true, nextCursor: 'empty' })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ items: [{ id: 'new', createdAt: new Date(1) }], hasMore: false });
  const server = { id: 's', client: { account: { id: 'first' }, gallery: { findAll } } };
  const servers = [server];
  let feed;
  function Read() {
    feed = useGalleryFeed({ servers, getRequest: () => ({}) });
    return null;
  }
  const render = () => act(async () => mountView(createElement(Read)));
  const flush = () => act(async () => vi.advanceTimersByTimeAsync(10));
  await render();
  await flush();
  expect(feed.items).toHaveLength(60);
  const settled = feed.items;
  await render();
  expect(feed.items).toBe(settled);
  await act(async () => {
    feed.loadMore();
    feed.loadMore();
  });
  expect(feed.isLoadingMore).toBe(true);
  expect(feed.items).toHaveLength(60);
  expect(findAll).toHaveBeenCalledTimes(2);
  delayed.resolve({
    items: [items.at(-1), { id: 'older', createdAt: new Date(2) }],
    hasMore: true,
    nextCursor: 'second',
  });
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
  expect(findAll.mock.calls.map(([request]) => request.cursor)).toEqual([
    undefined,
    'first',
    'second',
    'empty',
    undefined,
  ]);
});

it('pages raw server boundaries independently of connection order, failures and delayed first pages', async () => {
  const { render: mountView } = createQueryRoot({ fakeTimers: true });
  const page = (date, hasMore = true, id = 'same') => ({
    items: [{ id, createdAt: new Date(date) }],
    hasMore,
    nextCursor: hasMore ? 'after-' + date : undefined,
  });
  const slow = Promise.withResolvers();
  const server = (id, findAll) => ({ id, client: { account: { id: 'a' }, gallery: { findAll } } });
  const a = vi
    .fn()
    .mockResolvedValueOnce(page(100))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page(1, false, 'retry'));
  const b = vi
    .fn()
    .mockResolvedValueOnce(page(100))
    .mockResolvedValueOnce(page(30, false, 'last'));
  const servers = [server('c', () => slow.promise), server('b', b), server('a', a)];
  let feed;
  function Read() {
    feed = useGalleryFeed({ servers, mixed: true, getRequest: () => ({}) });
    return null;
  }
  const flush = () => act(async () => vi.advanceTimersByTimeAsync(20));
  await act(async () => mountView(createElement(Read)));
  await flush();
  expect(feed.items.map((row) => row.serverId)).toEqual(['a', 'b']);
  expect(feed.boundary.serverId).toBe('a');
  await act(async () => feed.loadMore());
  await flush();
  expect(feed.errors.map(({ serverId }) => serverId)).toEqual(['a']);
  expect(feed.boundary.serverId).toBe('b');
  await act(async () => feed.loadMore());
  await flush();
  expect(feed.hasMore).toBe(false);
  expect(b.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, 'after-100']);
  await act(async () => feed.errors[0].refetch());
  slow.resolve(page(150, false));
  await flush();
  expect(feed.errors).toEqual([]);
  expect(a.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, 'after-100', 'after-100']);
  expect(feed.items.map((row) => row.serverId + row.id)).toEqual(['csame', 'asame', 'bsame', 'blast', 'aretry']);
});

it('rebuilds the whole loaded range from fresh cursors and publishes it together after inserts and edits', async () => {
  const { client, render: mountView } = createQueryRoot();
  const row = (id, time) => ({ id, type: 'photo', createdAt: new Date(time) });
  const tail = Promise.withResolvers();
  const findAll = vi
    .fn()
    .mockResolvedValueOnce({ items: [row('a', 8), row('b', 7)], hasMore: true, nextCursor: 'old' })
    .mockResolvedValueOnce({ items: [row('c', 6), row('b', 4)], hasMore: true, nextCursor: 'moved' })
    .mockResolvedValueOnce({ items: [row('new', 10), row('c', 9)], hasMore: true, nextCursor: 'fresh' })
    .mockReturnValueOnce(tail.promise)
    .mockResolvedValueOnce({ items: [], hasMore: false });
  const server = { id: 's', client: { account: { id: 'me' }, gallery: { findAll } } };
  let feed;
  function Read() {
    feed = useGalleryFeed({ servers: [server], mixed: true, getRequest: () => ({}) });
    return null;
  }
  const ids = () => feed.items.map((row) => row.id);
  await act(async () => mountView(createElement(Read)));
  await act(async () => feed.loadMore());
  expect(ids()).toEqual(['a', 'b', 'c']);
  expect(+feed.boundary.createdAt).toBe(4);
  const refresh = () => client.invalidateQueries({ queryKey: ['gallery', 's', 'me'] });
  let refreshing;
  await act(async () => {
    refreshing = refresh();
  });
  expect(findAll.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, 'old', undefined, 'fresh']);
  expect(ids()).toEqual(['a', 'b', 'c']);
  await act(async () => {
    tail.resolve({ items: [row('a', 8), row('b', 4)], hasMore: false });
    await refreshing;
  });
  expect(ids()).toEqual(['new', 'c', 'a', 'b']);
  expect(feed.hasMore).toBe(false);
  await act(refresh);
  expect(ids()).toEqual([]);
  expect(findAll).toHaveBeenCalledTimes(5);
});

it('advances past a page of confirmed pairs and leaves the other server on its own cursor', async () => {
  const { render: mountView } = createQueryRoot();
  const photo = (id, time) => ({ id, type: 'photo', createdAt: new Date(time) });
  const paired = Array.from({ length: 60 }, (_, i) => photo('pair' + i, 500 - i));
  const local = paired.map((row) => ({ ...row, serverId: 'device', id: 'local' + row.id, type: 'device-photo' }));
  const matches = Object.fromEntries(paired.map((row, i) => [local[i].id, row.id]));
  const a = vi
    .fn()
    .mockResolvedValueOnce({ items: paired, hasMore: true, nextCursor: 'a1' })
    .mockResolvedValueOnce({ items: [photo('remote', 401)], hasMore: false });
  const b = vi
    .fn()
    .mockResolvedValueOnce({ items: [photo('remote', 300)], hasMore: true, nextCursor: 'b1' })
    .mockResolvedValueOnce({ items: [photo('older', 100)], hasMore: false });
  const servers = [a, b].map((findAll, i) => ({
    id: i ? 'b' : 'a',
    client: { account: { id: 'me' }, gallery: { findAll } },
  }));
  let feed;
  function Read() {
    feed = useGalleryFeed({ servers, mixed: true, getRequest: () => ({}) });
    return null;
  }
  await act(async () => mountView(createElement(Read)));
  const visible = () => mergeGalleryPairs([...feed.items, ...local], 'a', matches, (_, device) => device);
  expect(visible().filter((row) => row.serverId === 'a')).toEqual([]);
  expect(feed.boundary.serverId).toBe('a');
  await act(async () => feed.loadMore());
  expect(feed.boundary.serverId).toBe('b');
  expect(b).toHaveBeenCalledTimes(1);
  await act(async () => feed.loadMore());
  expect(feed.hasMore).toBe(false);
  expect(
    visible()
      .filter((row) => row.type === 'photo')
      .map((row) => row.serverId + row.id)
  ).toEqual(['aremote', 'bremote', 'bolder']);
  expect(a.mock.lastCall[0].cursor).toBe('a1');
  expect(b.mock.lastCall[0].cursor).toBe('b1');
});

it('keeps the original cursor when polling removes the last tile, and starts a filtered feed at the head', async () => {
  const { render: mountView } = createQueryRoot({ fakeTimers: true });
  const item = { id: 'pending', type: 'photo', createdAt: new Date(500), thumbnailPending: true };
  const findAll = vi
    .fn()
    .mockResolvedValueOnce({ items: [item], hasMore: true, nextCursor: 'raw' })
    .mockResolvedValueOnce({ items: [], hasMore: false })
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ items: [], hasMore: false });
  const server = { id: 's', client: { account: { id: 'me' }, gallery: { findAll } } };
  let feed;
  function Read({ group }) {
    feed = useGalleryFeed({ servers: [server], mixed: true, getRequest: () => ({ groupIds: [group] }) });
    return null;
  }
  const render = (group) => act(async () => mountView(createElement(Read, { group })));
  await render('a');
  await act(async () => vi.advanceTimersByTimeAsync(1800));
  expect(findAll.mock.lastCall[0]).toMatchObject({ itemIds: ['pending'], groupIds: ['a'] });
  expect(feed.items).toEqual([]);
  expect(feed.boundary.id).toBe('pending');
  await act(async () => feed.loadMore());
  const [request, signal] = findAll.mock.lastCall;
  expect(request.cursor).toBe('raw');
  await render('b');
  expect(signal.aborted).toBe(true);
  expect(findAll.mock.lastCall[0]).toMatchObject({ groupIds: ['b'], cursor: undefined });
  expect(feed.hasMore).toBe(false);
});
