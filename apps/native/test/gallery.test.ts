import { buildAlbumPath } from '@repo/shared/common';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createDeviceMediaRefresh,
  publishDeviceMediaStatuses,
  subscribeDeviceMediaStatuses,
} from '../src/lib/device-media-refresh';
import {
  galleryThumbnailUri,
  galleryTileKey,
  groupGalleryItems,
  indexGalleryPhotos,
  mergeGalleryFeedSources,
  mergeGalleryPairs,
  nextGalleryPage,
  refreshPendingThumbnails,
  sameGalleryTileProps,
  updateGalleryThumbnails,
} from '../src/utils/gallery-feed-merge';
import { captureOffsetMinutes, formatCaptureDate, parseCaptureDate } from '../src/utils/capture-date';
import { galleryDateFormatter, shortDateFormatter } from '../src/utils/dates';
import { placeInAlbum } from '../src/utils/gallery-actions';
import {
  getAnchoredGalleryOffset,
  getGalleryAnchor,
  getGalleryRowWindow,
  getVisibleDeviceIds,
  layoutGalleryGroups,
} from '../src/utils/gallery-window';

const item = (id: string, date: number, serverId = 'server') => ({
  id,
  serverId,
  capturedAt: new Date(date),
  createdAt: new Date(date),
});

it('stops album paths at missing ancestors and cycles without returning private fields', () => {
  const parent = { id: 'a', name: 'Trips', parentId: 'missing' };
  const child = { id: 'b', name: 'Lake', parentId: 'a' };
  const albums = new Map([parent, child].map((album) => [album.id, album]));
  const path = [
    { id: 'a', name: 'Trips' },
    { id: 'b', name: 'Lake' },
  ];
  expect(buildAlbumPath(albums, child.id)).toEqual(path);
  parent.parentId = child.id;
  expect(buildAlbumPath(albums, child.id)).toEqual(path);
});

it('skips existing placements and tracks failed photos separately from failed subalbums', async () => {
  const error = new Error('offline');
  const client = { addPhotos: vi.fn().mockRejectedValue(error), update: vi.fn().mockRejectedValueOnce(error) };
  const created = await placeInAlbum(client, 'new', [{ id: 'same' }], ['same'], 'create');
  expect(client.addPhotos).not.toHaveBeenCalled();
  expect(created).toMatchObject({ completedPhotoIds: ['same'], completedAlbumIds: [], failedAlbums: 1 });

  const albums = [{ id: 'placed', parentAlbumId: 'new' }, { id: 'same' }];
  const added = await placeInAlbum(client, 'new', albums, ['other'], 'add');
  expect(client.update.mock.calls).toEqual([
    ['same', { parentId: 'new' }],
    ['same', { parentId: 'new' }],
  ]);
  expect(added).toMatchObject({ completedPhotoIds: [], completedAlbumIds: ['placed', 'same'], failedPhotos: 1 });
});

describe('Gallery date corrections', () => {
  it('round-trips local times and rejects incomplete or impossible dates', () => {
    const local = new Date(2024, 1, 29, 14, 15, 16);
    expect(formatCaptureDate(local)).toBe('2024-02-29 14:15:16');
    expect(parseCaptureDate(formatCaptureDate(local))).toBe(local.toISOString());
    expect(parseCaptureDate('2023-02-29 14:15:16')).toBeNull();
    expect(parseCaptureDate('2024-02-29')).toBeNull();
    expect(parseCaptureDate('2024-02-29 24:00:00')).toBeNull();
    expect(parseCaptureDate('2024-02-29T14:15:16Z')).toBeNull();
    expect(parseCaptureDate('2024-02-29 14:15:16.123')).toBeNull();
    expect(parseCaptureDate('0000-01-01 12:00:00')).toBeNull();
  });

  it('shifts earlier and later by whole minutes and rejects empty or ambiguous changes', () => {
    expect(captureOffsetMinutes('1', '2', '15', true)).toBe(-1575);
    expect(captureOffsetMinutes('', '2', '', false)).toBe(120);
    for (const invalid of ['', '0', '-1', '1.5', '12abc', '9999999999']) {
      expect(captureOffsetMinutes('', '', invalid, false)).toBeNull();
    }
  });
});

describe('date display', () => {
  it('shows the file modification date in the selected time zone', () => {
    const instant = new Date('2024-02-29T23:30:00Z');
    expect(shortDateFormatter('en', 'UTC').format(instant)).toBe('29 Feb 2024');
    expect(shortDateFormatter('en', 'Europe/Warsaw').format(instant)).toBe('1 Mar 2024');
  });

  it('groups local calendar dates by day, month or year', () => {
    const date = new Date(2024, 1, 29, 23, 59);
    expect(galleryDateFormatter('day', 'en')!(date).label).toBe('Thursday, 29 February 2024');
    expect(galleryDateFormatter('month', 'en')!(date).label).toBe('February 2024');
    expect(galleryDateFormatter('year', 'en')!(date).label).toBe('2024');
    expect(galleryDateFormatter('none', 'en')).toBeUndefined();
  });

  it('keeps Monday through Sunday together without merging two first weeks in one calendar year', () => {
    const week = galleryDateFormatter('week', 'en')!;
    const monday = week(new Date(2024, 11, 30));
    expect(monday.label).toBe('30 Dec - 5 Jan 2025');
    expect(week(new Date(2025, 0, 5, 23, 59))).toEqual(monday);
    expect(week(new Date(2025, 0, 6)).key).not.toBe(monday.key);
    expect(week(new Date(2024, 0, 1)).key).not.toBe(monday.key);
  });
});

describe('mixed gallery feed merge', () => {
  it('skips unchanged tiles during checks but renders changed credentials, pairs, badges and controls', () => {
    const onPress = vi.fn();
    const tile = (changes: Record<string, unknown> = {}) => ({
      item: { type: 'photo', id: 'one', serverId: 'server', headers: { Authorization: 'first' }, ...changes },
      selected: false,
      onPress,
    });
    expect(sameGalleryTileProps(tile(), tile())).toBe(true);
    for (const change of [
      { headers: { Authorization: 'second' } },
      { headers: {} },
      { serverId: 'other' },
      { thumbnailPath: '/ready' },
      { deviceId: 'paired' },
      { badgeStatus: 'on-server' },
    ]) {
      expect(sameGalleryTileProps(tile(), tile(change))).toBe(false);
    }
    expect(sameGalleryTileProps(tile(), { ...tile(), selected: true })).toBe(false);
    expect(sameGalleryTileProps(tile(), { ...tile(), onPress: vi.fn() })).toBe(false);
    const local = { item: { type: 'device-photo' } };
    expect(sameGalleryTileProps(local, { ...local })).toBe(true);
    expect(sameGalleryTileProps(local, { item: { ...local.item } })).toBe(false);
  });

  it('formats once per local day and keeps the selected grouping and order', () => {
    const photos = [
      item('a', +new Date(2026, 1, 1, 1)),
      item('b', +new Date(2026, 1, 1, 0)),
      item('c', +new Date(2026, 0, 31, 23)),
      item('d', +new Date(2026, 0, 30, 12)),
    ];
    const month = vi.fn((date: Date) => ({ key: String(date.getMonth()), label: 'month' }));
    expect(groupGalleryItems(photos, month)).toEqual([
      { key: '1', label: 'month', items: photos.slice(0, 2) },
      { key: '0', label: 'month', items: photos.slice(2) },
    ]);
    expect(month).toHaveBeenCalledTimes(3);
    expect(groupGalleryItems(photos)).toEqual([{ key: 'all', label: '', items: photos }]);
  });

  it('only refreshes pending IDs and drops late results after an account switch or page replacement', async () => {
    const client = new QueryClient();
    const key = ['gallery', 'server', 'one', {}];
    const pending = {
      ...item('p', 1),
      type: 'photo' as const,
      groupId: 'g',
      groupName: 'Group',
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
    const page = { items: [photo, album, failed, video], hasMore: true, nextCursor: 'next' };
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
      nextCursor: 'next',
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
    expect(updateGalleryThumbnails(page, [{ ...ready, groupId: 'other' }]).items).toEqual([]);
    const changed = { ...photo, contentVersion: 'replaced', version: 'v3' };
    expect(updateGalleryThumbnails(page, [changed]).items).toEqual([changed]);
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
      mergeGalleryPairs(rows, 'server', { local: 'match' }, (server, device) => ({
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

  it('never publishes the upload-day copy before the verified Camera Roll slot becomes eligible', () => {
    const remote = (id: string, date: number, server?: string) => ({ ...item(id, date, server), type: 'photo' });
    const local = (id: string, date: number) => ({ ...item(id, date, 'device'), type: 'device-photo' });
    const cloud = [remote('only', 600), remote('a', 500), remote('b', 450), remote('a', 400, 'other')];
    const roll = [local('first', 300), local('second', 200)];
    const frames = [
      [3, 1],
      [4, 1],
      [4, 2],
    ].map(([serverCount, deviceCount]) => {
      const { items } = mergeGalleryFeedSources([
        { id: 'server', items: cloud.slice(0, serverCount), hasMore: serverCount < cloud.length, pending: false },
        { id: 'device', items: roll.slice(0, deviceCount), hasMore: deviceCount < roll.length, pending: false },
      ]);
      return mergeGalleryPairs(
        items,
        'server',
        deviceCount === 1 ? { first: 'a' } : { first: 'a', second: 'b' },
        (photo, device) => ({ ...photo, capturedAt: device.capturedAt }),
        new Set(['a', 'b'])
      ).map(({ serverId, id, capturedAt }) => [serverId, id, +capturedAt]);
    });
    const only = ['server', 'only', 600];
    const other = ['other', 'a', 400];
    const first = ['server', 'a', 300];
    expect(frames).toEqual([[only], [only, other, first], [only, other, first, ['server', 'b', 200]]]);
  });

  it('publishes the phone page while servers load, keeping the cursor available', () => {
    const roll = [item('local', 100, 'device')];
    const device = { id: 'device', items: roll, hasMore: true, pending: false, showAllLoaded: true };
    const server = { id: 'server', items: [], hasMore: true, pending: true };
    expect(mergeGalleryFeedSources([server, device])).toEqual({ items: roll, hasMore: true, nextSourceId: 'device' });
    const remote = item('server', 500);
    expect(mergeGalleryFeedSources([{ ...server, pending: false, items: [remote] }, device])).toEqual({
      items: [remote, ...roll],
      hasMore: true,
      nextSourceId: 'server',
    });
  });

  it('allows unrelated server photos while Camera Roll is still pending', () => {
    expect(
      mergeGalleryFeedSources([
        { id: 'server', hasMore: true, pending: false, items: [item('server', 500)] },
        { id: 'device', hasMore: false, pending: true, items: [] },
      ]).items
    ).toEqual([item('server', 500)]);
  });

  it('fills each 60-photo window without scanning ahead through thousands of displaced copies', () => {
    const count = 2500;
    const photos = Array.from({ length: count }, (_, i) => ({
      ...item('server-' + (count - i), 10000 - i),
      type: 'photo',
    }));
    const devices = Array.from({ length: count }, (_, i) => ({
      ...item('device-' + (i + 1), count - i, 'device'),
      type: 'device-photo',
    }));
    const mediaIds = Object.fromEntries(devices.map(({ id }, i) => [id, 'server-' + (i + 1)]));
    let remote = 60;
    let local = 40;
    let target = 60;
    let loads = 0;
    let serverPages = 0;
    for (;;) {
      const loaded = photos.slice(0, remote);
      const feed = mergeGalleryFeedSources([
        { id: 'server', items: loaded, hasMore: remote < count, pending: false },
        { id: 'device', items: devices.slice(0, local), hasMore: local < count, pending: false, showAllLoaded: true },
      ]);
      const tiles = mergeGalleryPairs(
        feed.items,
        'server',
        mediaIds,
        (_, device) => device,
        new Set(loaded.map(({ id }) => id))
      );
      expect(tiles).toEqual(devices.slice(0, local));
      if (remote < count) expect(feed.nextSourceId).toBe('server');
      expect(loads).toBeLessThanOrEqual(3);
      if (!feed.hasMore) {
        expect(tiles).toHaveLength(count);
        break;
      }
      if (tiles.length >= target) {
        expect(remote).toBeLessThanOrEqual(target + 60);
        expect(local).toBeLessThan(target + 40);
        target += 60;
        loads = 0;
        serverPages = 0;
      }
      loads++;
      if (nextGalleryPage(feed.nextSourceId!, local < count, false, serverPages) === 'device') local += 40;
      else {
        remote += 60;
        serverPages++;
      }
    }
  });

  it('advances an empty page that still has a next cursor', () => {
    const result = mergeGalleryFeedSources([
      { id: 'server', hasMore: false, pending: false, items: [item('server', 500)] },
      { id: 'device', hasMore: true, pending: false, items: [] },
    ]);
    expect(result.items).toEqual([]);
    expect(result.nextSourceId).toBe('device');
  });

  it('keeps Camera Roll order across page boundaries when imports share a modification time', () => {
    const roll = ['1', '2', '3', '4'].map((id) => item(id, 100, 'device'));
    for (const count of [2, 4]) {
      const { items } = mergeGalleryFeedSources([
        { id: 'device', items: roll.slice(0, count), hasMore: count < roll.length, pending: false },
      ]);
      expect(items).toEqual(roll.slice(0, count));
    }
  });

  it('orders tied IDs by type and connection without collapsing a photo into its album', () => {
    const photo = { ...item('same', 20, 'a'), type: 'photo' };
    const album = { ...photo, type: 'album' };
    const other = { ...photo, serverId: 'B' };
    const { items } = mergeGalleryFeedSources([
      { id: 'a', pending: false, hasMore: false, items: [album, photo] },
      { id: 'B', pending: false, hasMore: false, items: [other] },
    ]);
    expect(items).toEqual([other, photo, album]);
    expect(new Set(items.map(galleryTileKey)).size).toBe(3);
  });

  it('keeps mixed feed keys unique across repeated pages', () => {
    const duplicate = item('same', 500);
    const result = mergeGalleryFeedSources([
      { id: 'first', hasMore: false, pending: false, items: [duplicate] },
      { id: 'second', hasMore: false, pending: false, items: [duplicate] },
    ]);
    expect(result.items.map((entry) => `${entry.serverId}:${entry.id}`)).toEqual(['server:same']);
  });

  it('keeps both local assets when one server ID matches both, including below the date boundary', () => {
    const photo = { ...item('media', 100), type: 'photo' };
    const roll = ['a', 'b'].map((id) => ({ ...item(id, 500, 'device'), type: 'device-photo' }));
    const ids = { a: 'media', b: 'media' };
    const merge = (loaded: (typeof photo)[]) =>
      mergeGalleryPairs(roll, 'server', ids, (server, local) => ({ ...server, deviceId: local.id }), undefined, loaded);
    expect(merge([photo])).toEqual([{ ...photo, deviceId: 'a' }, roll[1]]);
    expect(merge([{ ...photo, serverId: 'other' }])).toEqual(roll);
    expect(merge([])).toEqual(roll);
  });
});

describe('native gallery row window', () => {
  it('reflows dates and keeps the original photo through simultaneous and successive first matches', () => {
    const remote = (id: string) => ({ ...item(id, 500, 's'), type: 'photo' });
    const local = (id: string) => ({ ...item(id, 100, 'device'), type: 'device-photo' });
    const day = (key: string, items: ReturnType<typeof remote>[]) => ({ key, label: key, items });
    const layout = (groups: ReturnType<typeof day>[], columns = 3) => ({
      groups,
      columns,
      origin: 50,
      layouts: layoutGalleryGroups(groups, 300, columns, { today: 24, yesterday: 20 }, 16).layouts,
    });
    const today = day('today', [remote('A'), remote('B'), remote('C'), remote('D')]);
    const yesterday = day('yesterday', [
      remote('stay'),
      remote('E'),
      remote('F'),
      local('a'),
      local('b'),
      local('e'),
      local('f'),
      local('d'),
    ]);
    const before = layout([today, yesterday]);
    // The local anchor starts 15 px above the viewport. One row disappears
    // above this date and another inside it, moving the anchor to column 3.
    const offset = 50 + 24 + 200 + 16 + 20 + 100 + 15;
    const anchor = getGalleryAnchor(before, offset);
    const merged = mergeGalleryPairs(
      [...today.items, ...yesterday.items],
      's',
      { a: 'A', b: 'B', e: 'E' },
      (photo, device) => ({ ...photo, deviceId: device.id, capturedAt: device.capturedAt })
    );
    expect(merged.map((photo) => photo.id)).toEqual(['C', 'D', 'stay', 'F', 'A', 'B', 'E', 'f', 'd']);
    const first = layout([day('today', merged.slice(0, 2)), day('yesterday', merged.slice(2))]);
    const next = getAnchoredGalleryOffset(before, first, offset, anchor);
    assert.isDefined(next);
    expect(next).toBe(offset - 200);
    // Upload refresh inserts a new date and a tile before the anchor, pushing it across a row boundary.
    const refreshed = layout([
      day('new', [remote('new')]),
      first.groups[0],
      day('yesterday', [remote('insert'), ...first.groups[1].items]),
    ]);
    const adjusted = getAnchoredGalleryOffset(first, refreshed, next, anchor);
    assert.isDefined(adjusted);
    expect(adjusted).toBe(next + 140 + 100);
    expect(
      getVisibleDeviceIds(refreshed.groups, refreshed.layouts, 3, 50, { offsetY: adjusted, viewportHeight: 60 })
    ).toEqual(['a', 'b', 'e']);
    const rotated = layout(refreshed.groups, 4);
    expect(getAnchoredGalleryOffset(refreshed, rotated, adjusted, anchor)).toBe(adjusted - 150);
    const collapsed = layout([refreshed.groups[2]]);
    expect(getAnchoredGalleryOffset(refreshed, collapsed, adjusted, anchor)).toBe(50 + 20 + 100 + 15);
  });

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
    expect(getAnchoredGalleryOffset(before, layout([rows[9]]), 285)).toBeUndefined();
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

it('refreshes changed feeds at checkpoints and settlement, isolating switched accounts and inactive feeds', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const target = { serverId: 'server', accountId: 'one' };
  let account = target.accountId;
  const refresh = createDeviceMediaRefresh(client, () => account);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  let count = 0;
  const fetch = vi.fn(async () => ({ count, cover: count }));
  const observe = (resource: string, id = 'server', owner = 'one', ...suffix: unknown[]) =>
    new QueryObserver(client, {
      queryKey: resource === 'gallery' ? [resource, id, owner, ...suffix] : [resource, id],
      queryFn: fetch,
      initialData: { count: 0, cover: 0 },
      staleTime: Infinity,
    }).subscribe(() => {});
  const closed = observe('gallery');
  const timeline = observe('gallery', 'server', 'one', {}, 'timeline');
  const block = observe('gallery', 'server', 'one', {}, 'window', ['photo']);
  const albums = observe('albums');
  const other = observe('gallery', 'other');
  const switched = observe('gallery', 'server', 'two');
  onTestFinished(() => {
    closed();
    timeline();
    block();
    albums();
    other();
    switched();
    refresh.clear();
    client.clear();
    vi.useRealTimers();
  });
  for (let i = 0; i < 59; i++) {
    count++;
    refresh.schedule(target);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(fetch).not.toHaveBeenCalled();
  refresh.schedule(target);
  await vi.advanceTimersByTimeAsync(1000);
  refresh.flush(target);
  expect(invalidate).toHaveBeenCalledTimes(3);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(client.getQueryData(['albums', 'server'])).toEqual({ count: 59, cover: 59 });
  expect(client.getQueryData(['gallery', 'other', 'one'])).toEqual({ count: 0, cover: 0 });
  expect(client.getQueryData(['gallery', 'server', 'two'])).toEqual({ count: 0, cover: 0 });
  closed();
  refresh.schedule(target);
  refresh.flush(target);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(client.getQueryState(['gallery', 'server', 'one'])?.isInvalidated).toBe(true);
  refresh.schedule(target);
  account = 'two';
  await vi.advanceTimersByTimeAsync(60_000);
  expect(invalidate).toHaveBeenCalledTimes(6);
});
