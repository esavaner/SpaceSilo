import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createDeviceMediaRefresh,
  publishDeviceMediaStatuses,
  subscribeDeviceMediaStatuses,
} from '../src/lib/device-media-refresh';
import {
  galleryThumbnailUri,
  indexGalleryPhotos,
  matchDeviceMediaToServerGallery,
  mergeGalleryFeedSources,
  mergeGalleryPairs,
  refreshPendingThumbnails,
  updateGalleryThumbnails,
} from '../src/utils/gallery-feed-merge';
import { getGalleryUploadEntry } from '../src/utils/gallery-upload';
import { getAnchoredGalleryOffset, getGalleryRowWindow, getVisibleDeviceIds } from '../src/utils/gallery-window';

const item = (id: string, date: number, serverId = 'server') => ({
  id,
  serverId,
  capturedAt: new Date(date),
  createdAt: new Date(date),
});

describe('mixed gallery feed merge', () => {
  it('only refreshes pending IDs and drops late results after an account switch or page replacement', async () => {
    const client = new QueryClient();
    const key = ['gallery', 'server', 'one', {}, 0];
    const pending = {
      ...item('p', 1),
      type: 'photo' as const,
      groupId: 'g',
      groupName: 'Group',
      thumbnailPending: true,
    };
    const ready = { ...pending, thumbnailPending: false, thumbnailPath: '/ready' };
    const page = { items: [pending, { ...ready, id: 'existing' }], hasMore: false };
    client.setQueryData(key, page);
    let account = 'one';
    const load = vi.fn(async () => ({ items: [ready], hasMore: false }));
    const refresh = () => refreshPendingThumbnails(client, key, () => account === key[2], load);
    const old = refresh();
    account = 'two';
    await old;
    expect(client.getQueryData(key)).toEqual(page);
    await refresh();
    expect(load).toHaveBeenCalledExactlyOnceWith(['p']);
    account = 'one';
    const stale = refresh();
    client.setQueryData(key, { ...page, hasMore: true });
    await stale;
    expect(client.getQueryData(key)).toEqual({ ...page, hasMore: true });
    load.mockRejectedValueOnce(new Error('offline'));
    await refresh();
    await refresh();
    expect(client.getQueryData(key)).toMatchObject({ items: [ready, page.items[1]], hasMore: true });
    await refresh();
    expect(load).toHaveBeenCalledTimes(4);
    client.clear();
  });

  it('keeps pending covers and photos in place and requests only ready thumbnails', () => {
    const base = { groupId: 'group', groupName: 'Group', thumbnailPending: true, baseUrl: 'https://server' };
    const photo = { ...base, ...item('p', 300), type: 'photo' as const, displayable: false };
    const album = { ...base, ...item('a', 200), type: 'album' as const, photoCount: 2 };
    const failed = { ...photo, id: 'failed' };
    const video = { ...photo, id: 'video', displayable: true };
    const page = { items: [photo, album, failed, video], hasMore: true, nextSkip: 4 };
    expect(page.items.map(galleryThumbnailUri)).toEqual([null, null, null, null]);
    expect(updateGalleryThumbnails(page, page.items)).toBe(page);
    const ready = { ...photo, thumbnailPending: false, displayable: true, thumbnailPath: '/p/thumbnail' };
    const updated = updateGalleryThumbnails(page, [
      { ...album, thumbnailPending: false, thumbnailPath: ready.thumbnailPath, photoCount: 1 },
      { ...ready, createdAt: new Date(500) },
      { ...failed, thumbnailPending: false },
      { ...video, thumbnailPending: false, duration: 7 },
    ]);
    expect(updated).toMatchObject({
      hasMore: true,
      nextSkip: 4,
      items: [
        { id: 'p', createdAt: photo.createdAt, displayable: true },
        { id: 'a', photoCount: 2 },
        { id: 'failed', thumbnailPending: false, displayable: false },
        { id: 'video', duration: 7, displayable: true },
      ],
    });
    expect(updated.items.map((row) => galleryThumbnailUri({ ...row, baseUrl: base.baseUrl }))).toEqual([
      'https://server/p/thumbnail',
      'https://server/p/thumbnail',
      null,
      null,
    ]);
    expect(updateGalleryThumbnails(page, [{ ...ready, groupId: 'other' }]).items[0].thumbnailPath).toBeUndefined();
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

  it('retains the device date and slot when the confirmed server copy enters a later page', () => {
    const local = { ...item('local', 300, 'device'), type: 'device-photo' };
    const other = { ...item('other', 200), type: 'photo' };
    const remote = { ...item('match', 100), type: 'photo' };
    const merge = (rows: (typeof local)[]) =>
      mergeGalleryPairs(rows, 'server', { local: 'on-server' }, { local: 'match' }, (server, device) => ({
        ...server,
        capturedAt: device.capturedAt,
      }));
    expect(merge([local, other])).toEqual([local, other]);
    expect(merge([local, other, remote])).toEqual([{ ...remote, capturedAt: local.capturedAt }, other]);
    expect(merge([remote, local, other])).toEqual([{ ...remote, capturedAt: local.capturedAt }, other]);
    expect(merge([remote, other])).toEqual([remote, other]);
    const indices = indexGalleryPhotos([other, { ...remote, deviceId: local.id }]);
    expect(indices.get('device:local')).toBe(1);
    expect(indices.get('server:match')).toBe(1);
    expect(indices.has('other:match')).toBe(false);
  });

  it('advances the source with the newer oldest loaded item before revealing older media', () => {
    const result = mergeGalleryFeedSources([
      {
        id: 'server',
        hasMore: true,
        pending: false,
        items: [item('server-new', 500), item('server-old', 100)],
      },
      {
        id: 'device',
        hasMore: true,
        pending: false,
        items: [item('device-new', 400, 'device'), item('device-old', 300, 'device')],
      },
    ]);

    expect(result.nextSourceId).toBe('device');
    expect(result.items.map((entry) => entry.id)).toEqual(['server-new', 'device-new', 'device-old']);
  });

  it('waits for both initial pages before inserting a source into an existing grid', () => {
    expect(
      mergeGalleryFeedSources([
        { id: 'server', hasMore: true, pending: false, items: [item('server', 500)] },
        { id: 'device', hasMore: false, pending: true, items: [] },
      ]).items
    ).toEqual([]);
  });

  it('advances an empty page that still has a next cursor', () => {
    const result = mergeGalleryFeedSources([
      { id: 'server', hasMore: false, pending: false, items: [item('server', 500)] },
      { id: 'device', hasMore: true, pending: false, items: [] },
    ]);
    expect(result.items).toEqual([]);
    expect(result.nextSourceId).toBe('device');
  });

  it('keeps mixed feed keys unique across repeated pages', () => {
    const duplicate = item('same', 500);
    const result = mergeGalleryFeedSources([
      { id: 'first', hasMore: false, pending: false, items: [duplicate] },
      { id: 'second', hasMore: false, pending: false, items: [duplicate] },
    ]);
    expect(result.items.map((entry) => `${entry.serverId}:${entry.id}`)).toEqual(['server:same']);
  });

  it('matches verified local media to one visible server tile', () => {
    const match = matchDeviceMediaToServerGallery(
      [item('media-1', 100)],
      [{ id: 'local-1' }, { id: 'local-2' }],
      'server',
      { 'local-1': 'on-server', 'local-2': 'stale' },
      { 'local-1': 'media-1', 'local-2': 'media-1' }
    );

    expect([...match.duplicateDeviceIds]).toEqual(['local-1']);
    expect(match.deviceByServerKey.get('server:media-1')).toBe('local-1');
  });
});

describe('native gallery row window', () => {
  it('anchors by device or server identity after merges, pagination and date group remeasurement', () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({ type: 'photo', id: String(index), serverId: 's' }));
    const local = { type: 'device-photo', id: 'local', serverId: 'device' };
    const pair = { ...rows[0], deviceId: local.id };
    const layout = (items: typeof rows, y = 100) => ({
      origin: 50,
      columns: 3,
      layouts: { day: { y, gridY: 20, width: 300 } },
      groups: [{ key: 'day', items }],
    });
    const before = layout([...rows.slice(0, 3), local, ...rows.slice(3)]);
    const merged = layout([rows[1], rows[2], pair, ...rows.slice(3)]);
    expect(getAnchoredGalleryOffset(before, merged, 285)).toBe(185);
    expect(getAnchoredGalleryOffset(merged, layout([rows[1], rows[2], pair], 80), 185)).toBe(165);
    expect(getAnchoredGalleryOffset(before, layout([...rows.slice(4), ...before.groups[0].items]), 285)).toBe(485);
    expect(getAnchoredGalleryOffset(before, merged, 0)).toBe(0);
    expect(getAnchoredGalleryOffset(layout(rows), layout([rows[1], rows[2], rows[3], pair]), 180)).toBe(280);
  });
  const items = Array.from({ length: 100 }, (_, index) => ({ type: 'device-photo', id: String(index) }));
  it.each([3, 4])('checks exactly seven visible rows at %i columns without rendering overscan', (columns) => {
    const groups = [{ key: 'day', items }];
    const layouts = { day: { width: 100 * columns, y: 30, gridY: 20 } };
    const visible = (offsetY: number) =>
      getVisibleDeviceIds(groups, layouts, columns, 50, { offsetY, viewportHeight: 700 });
    expect(visible(200)).toEqual(items.slice(columns, columns * 8).map((item) => item.id));
    expect(visible(201)).toEqual(items.slice(columns, columns * 9).map((item) => item.id));
    expect(visible(199)).toEqual(items.slice(0, columns * 8).map((item) => item.id));
  });

  it('uses measured date group origins, partial rows and merged local IDs across layout changes', () => {
    const groups = [
      { key: 'one', items: items.slice(0, 4) },
      {
        key: 'two',
        items: [
          { type: 'photo', id: 'server' },
          { type: 'photo', id: 'matched', deviceId: 'local' },
          ...items.slice(4),
        ],
      },
    ];
    const layouts = { one: { width: 300, y: 0, gridY: 20 }, two: { width: 300, y: 230, gridY: 30 } };
    const viewport = { offsetY: 229, viewportHeight: 70 };
    expect(getVisibleDeviceIds(groups, layouts, 3, 10, viewport)).toEqual(['3', 'local', '4']);
    expect(getVisibleDeviceIds(groups, layouts, 4, 10, viewport)).toEqual(['local', '4', '5']);
    expect(getVisibleDeviceIds(groups, layouts, 4, null, viewport)).toEqual([]);
    expect(getVisibleDeviceIds(groups, {}, 3, 10, viewport)).toEqual([]);
    expect(getVisibleDeviceIds(groups, layouts, 3, 10, { ...viewport, offsetY: 230, viewportHeight: 40 })).toEqual([]);
  });
  it('keeps mounted tiles bounded as more photos are loaded', () => {
    for (const count of [100, 1000, 10000]) {
      expect(getGalleryRowWindow(count, 2, 100, 300, 2300, 1000), `${count} photos`).toEqual({
        start: 16,
        end: 34,
        height: Math.ceil(count / 2) * 100,
      });
    }
  });

  it('does not mount distant groups above or below the viewport', () => {
    expect(getGalleryRowWindow(100, 2, 100, 5000, 0, 1000)).toEqual({ start: 0, end: 0, height: 5000 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 7000, 1000)).toEqual({ start: 50, end: 50, height: 5000 });
  });

  it('preserves partial final rows and recalculates after rotation', () => {
    expect(getGalleryRowWindow(21, 2, 100, 0, 900, 1000)).toEqual({ start: 5, end: 11, height: 1100 });
    expect(getGalleryRowWindow(21, 3, 80, 0, 400, 1000)).toEqual({ start: 1, end: 7, height: 560 });
  });

  it('waits for layout before mounting images', () => {
    expect(getGalleryRowWindow(100, 2, 0, 0, 0, 1000)).toEqual({ start: 0, end: 0, height: 0 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 0, 0)).toEqual({ start: 0, end: 0, height: 5000 });
  });
});

it('coalesces 100 commits, settlement and simultaneous uploads, isolating switched accounts and inactive feeds', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const target = { serverId: 'server', accountId: 'one' };
  let account = target.accountId;
  const refresh = createDeviceMediaRefresh(client, () => account);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  let count = 0;
  const fetch = vi.fn(async () => ({ count, cover: count }));
  const observe = (resource: string, id = 'server', owner = 'one') =>
    new QueryObserver(client, {
      queryKey: resource === 'gallery' ? [resource, id, owner] : [resource, id],
      queryFn: fetch,
      initialData: { count: 0, cover: 0 },
      staleTime: Infinity,
    }).subscribe(() => {});
  const closed = observe('gallery');
  const albums = observe('albums');
  const other = observe('gallery', 'other');
  const switched = observe('gallery', 'server', 'two');
  onTestFinished(() => {
    closed();
    albums();
    other();
    switched();
    refresh.clear();
    client.clear();
    vi.useRealTimers();
  });
  for (let i = 0; i < 100; i++) {
    count++;
    refresh.schedule(target);
    await vi.advanceTimersByTimeAsync(10);
  }
  refresh.schedule(target);
  await vi.advanceTimersByTimeAsync(500);
  expect(invalidate).toHaveBeenCalledTimes(3);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(['albums', 'server'])).toEqual({ count: 100, cover: 100 });
  expect(client.getQueryData(['gallery', 'other', 'one'])).toEqual({ count: 0, cover: 0 });
  expect(client.getQueryData(['gallery', 'server', 'two'])).toEqual({ count: 0, cover: 0 });
  closed();
  refresh.schedule(target);
  await vi.advanceTimersByTimeAsync(1500);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(client.getQueryState(['gallery', 'server', 'one'])?.isInvalidated).toBe(true);
  refresh.schedule(target);
  account = 'two';
  await vi.advanceTimersByTimeAsync(1500);
  expect(invalidate).toHaveBeenCalledTimes(6);
});

it('uses the Gallery upload shortcut only for selected phone photos', () => {
  for (const [platform, count] of [
    ['android', 2],
    ['ios', 1],
  ] as const) {
    expect(getGalleryUploadEntry(platform, count), platform).toBe('device-selection');
    expect(getGalleryUploadEntry(platform, 0), platform).toBe('picker');
  }
  expect(getGalleryUploadEntry('web', 2)).toBe('picker');
});
