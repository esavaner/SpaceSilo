import { cachedClient, observeQuery } from '../fixtures/query-cache';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  createDeviceMediaRefresh,
  publishDeviceMediaStatuses,
  subscribeDeviceMediaStatuses,
} from '@/lib/device-media-refresh';
import { refreshPendingThumbnails } from '@/utils/gallery-feed-merge';

it('only refreshes pending IDs and drops late results after an account switch or page replacement', async () => {
  const client = cachedClient();
  const key = ['gallery', 'server', 'one', {}];
  const pending = {
    id: 'p',
    serverId: 'server',
    createdAt: new Date(1),
    type: 'photo' as const,
    shelfId: 'g',
    shelfName: 'Shelf',
    thumbnailPending: true,
  };
  const ready = {
    ...pending,
    thumbnailPending: false,
    thumbnailPath: '/ready',
    thumbnailVersion: 'v2',
    thumbHash: 'blur',
  };
  const page = { items: [pending, { ...ready, id: 'existing' }], hasMore: false };
  const feed = { pages: [page], pageParams: [undefined] };
  client.setQueryData(key, feed);
  let account = 'one';
  const load = vi.fn(async () => ({ items: [ready], hasMore: false }));
  const refresh = () => refreshPendingThumbnails(client, key, () => account === key[2], load);
  const old = refresh();
  account = 'two';
  await old;
  expect(client.getQueryData(key)).toEqual(feed);
  await refresh();
  expect(load).toHaveBeenCalledExactlyOnceWith(['p']);
  account = 'one';
  const stale = refresh();
  const replaced = { ...feed, pages: [{ ...page, hasMore: true, nextCursor: 'more' }] };
  client.setQueryData(key, replaced);
  await stale;
  expect(client.getQueryData(key)).toEqual(replaced);
  load.mockRejectedValueOnce(new Error('offline'));
  await refresh();
  await refresh();
  expect(client.getQueryData(key)).toMatchObject({
    pages: [{ items: [ready, page.items[1]], hasMore: true, nextCursor: 'more' }],
  });
  load.mockClear();
  await refresh();
  expect(load).not.toHaveBeenCalled();
});

it('detaches an old account and filters unrelated server and account changes', () => {
  const first = { serverId: 's', accountId: 'one' };
  const next = { ...first, accountId: 'two' };
  const update = vi.fn();
  const leave = subscribeDeviceMediaStatuses(first, update);
  publishDeviceMediaStatuses(next, ['other']);
  publishDeviceMediaStatuses({ ...first, serverId: 'second' }, ['other']);
  leave();
  const close = subscribeDeviceMediaStatuses(next, update);
  publishDeviceMediaStatuses(first, ['late']);
  publishDeviceMediaStatuses(next, ['current']);
  close();
  publishDeviceMediaStatuses(next, ['closed']);
  expect(update).toHaveBeenCalledExactlyOnceWith(['current']);
});

it('refreshes changed feeds at checkpoints and settlement, isolating switched accounts and inactive feeds', async () => {
  vi.useFakeTimers();
  const client = cachedClient();
  const target = { serverId: 'server', accountId: 'one' };
  let account = target.accountId;
  const refresh = createDeviceMediaRefresh(client, () => account);
  onTestFinished(() => {
    refresh.clear();
    vi.useRealTimers();
  });
  const gallery = ['gallery', target.serverId, account];
  const timeline = observeQuery(client, [...gallery, {}, 'timeline']);
  const block = observeQuery(client, [...gallery, {}, 'window', ['photo']]);
  const albums = observeQuery(client, ['albums', target.serverId]);
  const search = observeQuery(client, ['album-search', target.serverId, 'holiday']);
  const active = [timeline, block, albums, search];
  const other = observeQuery(client, ['gallery', 'other', account]);
  const switched = observeQuery(client, ['gallery', target.serverId, 'two']);
  client.setQueryData(gallery, []);

  refresh.schedule(target);
  await vi.advanceTimersByTimeAsync(59_000);
  refresh.schedule(target);
  expect(timeline).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  for (const load of active) expect(load).toHaveBeenCalledOnce();
  expect(client.getQueryState(gallery)?.isInvalidated).toBe(true);

  refresh.schedule(target);
  refresh.flush(target);
  for (const load of active) expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  refresh.schedule(target);
  account = 'two';
  await vi.advanceTimersByTimeAsync(60_000);
  for (const load of active) expect(load).toHaveBeenCalledTimes(2);
  expect(other).not.toHaveBeenCalled();
  expect(switched).not.toHaveBeenCalled();
});
