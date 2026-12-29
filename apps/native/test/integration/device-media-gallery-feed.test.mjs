import {
  bytesByUri,
  cacheVerified,
  cameraRollMembers,
  contentSize,
  galleryFixture,
  nativeHash,
  readBytes,
  target,
} from '../fixtures/device-media-ledger.mjs';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { photo } from '../fixtures/device-media';
import { mountDeviceGallery } from '../fixtures/device-media-gallery.mjs';
import { fullPermission, libraryPage, response } from '../fixtures/device-media-sync.mjs';
import { advance } from '../fixtures/react-root.mjs';
import { hashDeviceMediaItem } from '@/lib/device-media-library';
import * as refresh from '@/lib/device-media-refresh';
import { invalidateDeviceMediaMatches } from '@/lib/device-media-store';
import { getDeviceMediaGalleryBadgeStatus } from '@/utils/device-media-status';
import { DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS } from '@/utils/device-media-status-cache';
import { mergeGalleryFeedSources, mergeGalleryPairs } from '@/utils/gallery-feed-merge';
import { galleryChecks, galleryDemand, galleryTimeline } from '@/utils/gallery-timeline';

it('keeps the deep Camera Roll extent during re-enumeration and clears it when access is revoked', async () => {
  const [first, last] = galleryFixture(2);
  const positions = [first, last].map(({ id, platformAssetId }, i) => ({ id, assetId: platformAssetId, time: 2 - i }));
  const refresh = Promise.withResolvers();
  const timeline = vi.fn().mockResolvedValueOnce(positions).mockReturnValueOnce(refresh.promise);
  const page = vi.fn(async ({ cameraRollIds }) => ({
    permission: fullPermission,
    items: cameraRollIds ? [last] : [first],
    companions: { access: 'all', groups: new Map() },
    nextCursor: cameraRollIds ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, changed } = await mountDeviceGallery(page, timeline);
  const wanted = [last.platformAssetId];
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, wanted });
  });
  await render();
  expect(state.items).toEqual([first, last]);
  await act(async () => changed([]));
  expect(state.timeline).toEqual(positions);
  expect(state.items).toEqual([first, last]);
  page.mockResolvedValueOnce({ permission: { granted: false }, items: [], nextCursor: null });
  await act(async () => changed([]));
  await act(async () => refresh.resolve(positions));
  expect(state.timeline).toBeUndefined();
  expect(state.items).toEqual([]);
});

it('keeps the viewed Camera Roll photo mounted on return from sharing until the library removes it', async () => {
  const [first, viewed] = galleryFixture(2);
  const positions = [first, viewed].map(({ id, platformAssetId }) => ({ id, assetId: platformAssetId, time: 1 }));
  const refresh = Promise.withResolvers();
  const head = {
    permission: fullPermission,
    items: [first],
    companions: { access: 'all', groups: new Map() },
    nextCursor: 'more',
  };
  const deep = { permission: head.permission, items: [viewed], nextCursor: null };
  const page = vi.fn(async ({ cameraRollIds }) => (cameraRollIds ? deep : head));
  const { renderHook, useDeviceMediaGallery } = await mountDeviceGallery(page, async () => positions);
  const { AppState } = await import('react-native');
  using listener = vi.spyOn(AppState, 'addEventListener');
  const wanted = [viewed.platformAssetId];
  const visible = [];
  const render = renderHook(({ viewerId }) => {
    const state = useDeviceMediaGallery({ enabled: true, wanted, viewerId });
    if (viewerId) visible.push(state.items.some(({ id }) => id === viewerId));
  });
  await render();
  await render({ viewerId: viewed.id });
  const change = listener.mock.calls.find(([event]) => event === 'change')[1];
  await act(async () => change('background'));
  page.mockResolvedValueOnce(head).mockReturnValueOnce(refresh.promise);
  await act(async () => change('active'));
  expect(page.mock.lastCall[0].cameraRollIds).toEqual([viewed.platformAssetId]);
  expect(visible.at(-1)).toBe(true);
  await act(async () => refresh.resolve(deep));
  expect(visible).not.toContain(false);
  await act(async () => change('background'));
  page.mockResolvedValueOnce({ ...head, companions: undefined, nextCursor: null });
  await act(async () => change('active'));
  expect(visible.at(-1)).toBe(false);
});

it('keeps already paged phone items open while reconnect restores a pair with a slow size read', async () => {
  const [first, second] = galleryFixture(2);
  const full = { ...second, components: [{ ...second.components[0], uri: 'content://second' }] };
  await cacheVerified([{ item: full, mediaId: 'remote' }]);
  const light = { ...full, components: [{ ...full.components[0], size: null }] };
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const page = vi.fn(async ({ cursor }) => ({
    permission: { granted: true },
    items: [cursor ? light : first],
    nextCursor: cursor ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(page);
  let state;
  const render = renderHook(({ connected }) => {
    state = useDeviceMediaGallery({ enabled: true, server: connected ? server : undefined });
  });
  await render();
  await act(async () => state.loadMore());
  await render({ connected: true });
  expect(contentSize).toHaveBeenCalledOnce();
  expect(state.items).toEqual([first, light]);
  expect(state.mediaIds[second.id]).toBeUndefined();
  await act(async () => delayed.resolve(3));
  expect(state.mediaIds[second.id]).toBe('remote');
  expect(page).toHaveBeenCalledTimes(2);
  expect(check).not.toHaveBeenCalled();
});

it('drops the old Gallery match and digest when only the separately listed companion is edited', async () => {
  const [main, raw] = galleryFixture(2);
  const item = { ...main, components: [main.components[0], { ...raw.components[0], role: 'raw', filename: '0.dng' }] };
  await hashDeviceMediaItem(item);
  await cacheVerified([{ item, mediaId: 'old' }]);
  const page = async () => ({ permission: { granted: true }, items: [{ ...item }], nextCursor: null });
  const { renderHook, useDeviceMediaGallery, server, check, changed } = await mountDeviceGallery(page);
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
  });
  await render();
  expect(state.mediaIds[item.id]).toBe('old');
  await act(async () => state.onVisibleDeviceIds([item.id]));
  const edited = Uint8Array.of(3, 2, 1);
  bytesByUri.set(raw.uri, edited);
  await act(async () => changed([raw.platformAssetId]));
  expect(state.mediaIds[item.id]).toBeUndefined();
  await advance(100);
  expect(check.mock.lastCall[0].assets[0].components[1]).toEqual({
    role: 'sidecar:dng',
    sha256: createHash('sha256').update(edited).digest('hex'),
  });
  expect(readBytes).toHaveBeenCalledTimes(3);
});

it('publishes D + O in every indexed frame across cold checks, a date edit, a size collision and a warm reopen', async () => {
  const originals = galleryFixture(145).map((item, i) => (i === 143 ? item : photo({ id: String(i), size: 200 + i })));
  const displaced = originals[143];
  const local = originals.map(({ id, platformAssetId, size }, i) => ({
    id,
    assetId: platformAssetId,
    time: 1000 - i,
    mainSize: size,
  }));
  const remote = (id, mainSize, time, serverId = target.serverId) => ({
    id,
    type: 'photo',
    shelfId: 'personal',
    serverId,
    mainSize,
    time,
  });
  const index = [
    remote('media', 3, 5000),
    remote('same-size', 3, 4999),
    remote('other', 99, 4998),
    remote('media', 3, 4997, 'away'),
    { ...remote('media', undefined, 4996), type: 'album' },
    remote('deep', 289, 911),
  ];
  const page = vi.fn(async ({ cameraRollIds }) => ({
    permission: fullPermission,
    items: cameraRollIds
      ? originals.filter((item) => cameraRollIds.includes(item.platformAssetId))
      : originals.slice(0, 40),
    companions: { access: 'all', groups: new Map() },
    nextCursor: cameraRollIds ? null : 'more',
  }));
  const delayed = Promise.withResolvers();
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    page,
    async () => local
  );
  check.mockImplementationOnce(async ({ assets }) => {
    await delayed.promise;
    return response(assets);
  });
  const frames = [];
  let demand, reservations, timeline;
  const render = renderHook(() => {
    const state = useDeviceMediaGallery({ enabled: true, server, wanted: demand?.device, checks: demand?.checks });
    reservations = useGalleryPairReservations(state, server, [], 'personal', index);
    const matches = new Map(Object.entries(state.mediaIds).filter(([, id]) => id));
    for (const row of local) {
      if (reservations.offPage.has(row.assetId)) matches.set(row.id, reservations.offPage.get(row.assetId));
    }
    timeline = galleryTimeline(index, state.timeline ?? [], server.id, matches, undefined, reservations.reserved);
    if (state.timeline)
      frames.push(timeline.entries.map((entry) => entry.serverId + ':' + entry.type + ':' + entry.id));
  });
  await render({ key: 'cold' });
  const checks = galleryChecks(reservations.checks, timeline, 0, 15);
  expect([...checks.keys()]).toEqual([displaced.id]);
  demand = galleryDemand(timeline, 0, checks);
  expect(demand.device).toContain(displaced.platformAssetId);
  expect(demand.device).not.toContain('141');
  await render({ key: 'cold' });
  await advance(5000);
  expect(check).toHaveBeenCalledOnce();
  expect(timeline.index.has('server:media')).toBe(false);
  expect(timeline.index.has('server:same-size')).toBe(false);
  expect(timeline.index.has('server:other')).toBe(true);
  expect(timeline.index.has('away:media')).toBe(true);
  expect(timeline.index.has('server:album:media')).toBe(true);
  await act(async () => delayed.resolve());
  expect(timeline.index.get('server:media')).toBe(timeline.index.get('device:' + displaced.id));
  expect(timeline.index.has('server:same-size')).toBe(true);
  const settled = frames.at(-1);
  expect(settled).toHaveLength(149);
  await render({ key: 'warm' });
  await advance(500);
  expect(check).toHaveBeenCalledOnce();
  expect(frames.at(-1)).toEqual(settled);
  for (const frame of frames) {
    expect(frame).not.toContain('server:photo:media');
    expect(frame).not.toContain('server:photo:deep');
    expect(frame.filter((key) => key.startsWith('device:'))).toEqual(
      local.map(({ id }) => 'device:device-photo:' + id)
    );
  }
});

it('releases an indexed server photo when its only candidate disappears before the direct read', async () => {
  const [first, gone] = galleryFixture(2);
  const index = [{ id: 'media', type: 'photo', serverId: target.serverId, time: 10, mainSize: 4 }];
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async ({ cameraRollIds }) => ({
      permission: fullPermission,
      items: cameraRollIds ? [] : [first],
      companions: { access: 'all', groups: new Map() },
      nextCursor: cameraRollIds ? null : 'more',
    }),
    async () => [
      { id: first.id, assetId: first.platformAssetId, time: 8, mainSize: 3 },
      { id: gone.id, assetId: gone.platformAssetId, time: 7, mainSize: 4 },
    ]
  );
  let reservations;
  const render = renderHook(({ wanted }) => {
    const state = useDeviceMediaGallery({ enabled: true, server, wanted });
    reservations = useGalleryPairReservations(state, server, [], 'personal', index);
  });
  await render();
  expect(reservations.reserved.has('media')).toBe(true);
  await render({ wanted: [gone.platformAssetId] });
  expect(reservations.reserved.size).toBe(0);
  expect(check).not.toHaveBeenCalled();
});

it('releases failed candidates under limited access without immediately repeating the check', async () => {
  const [item] = galleryFixture(1);
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async () => ({
      permission: { status: 'limited', granted: true },
      items: [item],
      nextCursor: null,
    })
  );
  check.mockRejectedValue(new Error('offline'));
  const photos = [{ id: 'media', type: 'photo', serverId: target.serverId, mainSize: item.size }];
  let state, reservations;
  const render = renderHook(({ checks }) => {
    state = useDeviceMediaGallery({ enabled: true, server, checks });
    reservations = useGalleryPairReservations(state, server, photos);
  });
  await render({ checks: [] });
  expect(reservations.reserved.has('media')).toBe(true);
  await act(async () => state.onVisibleDeviceIds([item.id]));
  await render({ checks: [...galleryChecks(reservations.checks).keys()] });
  await advance(100);
  expect(reservations.reserved.size).toBe(0);
  expect(state.mediaIds[item.id]).toBeUndefined();
  await render({ checks: [...galleryChecks(reservations.checks).keys()] });
  await advance(1000);
  expect(check).toHaveBeenCalledOnce();
  expect(cameraRollMembers).not.toHaveBeenCalled();
});

it('lets the next Camera Roll page paint while an earlier pair is restoring', async () => {
  const [first, second] = galleryFixture(2);
  const full = { ...first, components: [{ ...first.components[0], uri: 'content://first' }] };
  await cacheVerified([{ item: full, mediaId: 'match' }]);
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const light = { ...full, components: [{ ...full.components[0], size: null }] };
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } = await mountDeviceGallery(
    async ({ cursor }) => ({
      items: [cursor ? second : light],
      nextCursor: cursor ? null : 'more',
      permission: { granted: true },
    })
  );
  const photos = ['match', 'remote'].map((id) => ({ id, type: 'photo', serverId: target.serverId }));
  const frames = [];
  let state;
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const { reserved } = useGalleryPairReservations(state, server, photos);
    frames.push([
      ...state.items.map((item) => item.id),
      ...photos.filter(({ id }) => !reserved.has(id)).map(({ id }) => id),
    ]);
  });
  await render();
  expect(frames.at(-1)).toEqual([first.id, 'remote']);
  expect(state.loading).toBe(false);
  await act(async () => state.loadMore());
  expect(frames.at(-1)).toEqual([first.id, second.id, 'remote']);
  await act(async () => delayed.resolve(3));
  expect(state.mediaIds[first.id]).toBe('match');
  expect(frames.flat()).not.toContain('match');
  expect(check).not.toHaveBeenCalled();
});

it('keeps the same verified prefix across independently delayed server and Camera Roll pages', async () => {
  const originals = galleryFixture(127);
  const member = (id) => ({
    id,
    uri: 'file:///storage/emulated/0/DCIM/Camera/' + id + '.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: 'primary:volume:1:1',
  });
  const cloud = originals.map(({ platformAssetId }, i) => ({
    id: 'm' + platformAssetId,
    type: 'photo',
    serverId: target.serverId,
    createdAt: new Date(500 - i),
  }));
  await cacheVerified(originals.map((item, i) => ({ item, mediaId: cloud[i].id })));
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockImplementation(async (ids) => ids.map(member)).mockReturnValueOnce(delayed.promise);
  const page = vi.fn(async (options) => libraryPage(originals, options));
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } =
    await mountDeviceGallery(page);
  const frames = [];
  let state;
  const show = renderHook(({ count }) => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const photos = cloud.slice(0, count);
    const { reserved } = useGalleryPairReservations(state, server, photos);
    const { items } = mergeGalleryFeedSources([
      { id: 'server', items: photos, hasMore: count < cloud.length, pending: false },
      {
        id: 'device',
        items: state.items.map(({ id }, i) => ({
          type: 'device-photo',
          serverId: 'device',
          id,
          createdAt: new Date(200 - i),
        })),
        hasMore: state.hasMore,
        pending: state.loading,
      },
    ]);
    frames.push(
      mergeGalleryPairs(
        items,
        server.id,
        state.mediaIds,
        (remote, local) => ({ ...remote, deviceId: local.id, createdAt: local.createdAt }),
        reserved,
        photos
      ).map((tile) => [tile.deviceId ?? tile.id, +tile.createdAt])
    );
  });
  await show({ count: 60 });
  expect(cameraRollMembers.mock.calls[0][0]).toHaveLength(20);
  await act(async () => delayed.resolve(cameraRollMembers.mock.calls[0][0].map(member)));
  await show({ count: 120 });
  await act(async () => state.loadMore());
  await show({ count: 127 });
  await act(async () => state.loadMore());
  await act(async () => state.loadMore());
  const expected = originals.map(({ id }, i) => [id, 200 - i]);
  let published = 0;
  for (const frame of frames) {
    expect(frame).toEqual(expected.slice(0, frame.length));
    expect(frame.length).toBeGreaterThanOrEqual(published);
    published = frame.length;
  }
  expect(frames.at(-1)).toEqual(expected);
  expect(page).toHaveBeenCalledTimes(4);
  expect(cameraRollMembers.mock.calls.map(([ids]) => ids.length)).toEqual([20, 60, 7]);
  expect(check).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('keeps limited rows usable, retries the failed cursor and isolates overlapping loads across accounts', async () => {
  const [first, second, third] = galleryFixture(3);
  const permission = { status: 'limited', granted: true };
  const initial = { permission, items: [first], nextCursor: 'more' };
  const old = Promise.withResolvers();
  const current = Promise.withResolvers();
  const page = vi
    .fn()
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(current.promise)
    .mockResolvedValueOnce({ permission, items: [], nextCursor: null, error: 'enumeration-failed' })
    .mockResolvedValueOnce({ permission, items: [second, third], nextCursor: 'repeat' })
    .mockResolvedValueOnce({ permission, items: [], nextCursor: 'repeat' })
    .mockResolvedValueOnce({ permission: { granted: false }, items: [], nextCursor: null, error: 'permission-denied' });
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(page);
  let state;
  const beginLoad = () =>
    act(async () => {
      void state.loadMore();
    });
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
  });
  await render();
  await beginLoad();
  expect(state.loadingMore).toBe(true);
  expect(state.items).toEqual([first]);
  server.client.account = { id: 'other' };
  await render();
  await beginLoad();
  expect(page).toHaveBeenCalledTimes(4);
  await act(async () => old.resolve({ permission, items: [third], nextCursor: null }));
  await beginLoad();
  expect(page).toHaveBeenCalledTimes(4);
  expect(state.items).toEqual([first]);
  await act(async () => current.resolve({ permission, items: [first, second], nextCursor: 'last' }));
  expect(state.items).toEqual([first, second]);
  await act(async () => state.loadMore());
  expect(state.error).toBe('load');
  expect(state.items).toEqual([first, second]);
  expect(state.hasMore).toBe(true);
  await act(async () => state.refresh());
  expect(page.mock.calls.map(([options]) => options.cursor)).toEqual([
    undefined,
    'more',
    undefined,
    'more',
    'last',
    'last',
  ]);
  expect(state.items).toEqual([first, second, third]);
  await act(async () => state.loadMore());
  expect(state.error).toBe('load');
  expect(state.items).toEqual([first, second, third]);
  await act(async () => state.refresh());
  expect(state.items).toEqual([]);
  expect(state.permission.granted).toBe(false);
  expect(state.hasMore).toBe(false);
  expect(check).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('publishes one tile from the first cold frame across relaunch, staggered pages and upload refresh', async () => {
  const [first, second] = galleryFixture(2);
  const light = (item) => ({ ...item, components: item.components.map((part) => ({ ...part, size: null })) });
  const page = vi.fn(async ({ cursor }) => ({
    permission: { granted: true },
    items: [light(cursor ? second : first)],
    nextCursor: cursor ? null : 'more',
  }));
  const { renderHook, useDeviceMediaGallery, useGalleryPairReservations, server, check } =
    await mountDeviceGallery(page);
  const remote = (id) => ({ id, serverId: 'server', type: 'photo', mainSize: 3, createdAt: new Date(500) });
  const photos = [remote('media')];
  let state;
  const frames = [];
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    const { reserved } = useGalleryPairReservations(state, server, photos);
    const mixed = mergeGalleryFeedSources([
      { id: 'server', items: photos, hasMore: false, pending: false },
      {
        id: 'device',
        items: state.items.map(({ id }) => ({
          id,
          serverId: 'device',
          type: 'device-photo',
          createdAt: new Date(id === first.id ? 200 : 100),
        })),
        hasMore: state.hasMore,
        pending: state.loading && !state.items.length,
      },
    ]);
    frames.push(
      mergeGalleryPairs(
        mixed.items,
        'server',
        state.mediaIds,
        (photo, local) => ({
          ...photo,
          deviceId: local.id,
        }),
        reserved
      ).map((tile) => tile.deviceId ?? tile.id)
    );
  });
  const visible = async (...ids) => {
    await act(async () => state.onVisibleDeviceIds(ids));
    await advance(100);
  };
  await render({ key: 'cold' });
  expect(frames.at(-1)).toEqual([first.id]);
  expect(frames.flat()).not.toContain('media');
  expect(check).not.toHaveBeenCalled();
  await visible(first.id);
  expect(frames.at(-1)).toEqual([first.id]);
  expect(check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
  frames.length = 0;
  await render({ key: 'warm' });
  await visible(first.id);
  await visible();
  await visible(first.id);
  expect(frames.at(-1)).toEqual([first.id]);
  const painted = frames.slice(frames.findIndex((frame) => frame.length));
  expect(painted.every((frame) => frame.length === 1 && frame[0] === first.id)).toBe(true);
  await cacheVerified([{ item: second, mediaId: 'later' }]);
  await act(async () => state.loadMore());
  expect(frames.at(-1)).toEqual([first.id, second.id]);
  photos.push(remote('later'));
  await render({ key: 'warm' });
  await visible(second.id);
  await cacheVerified([{ item: second, mediaId: 'later' }]);
  await act(async () => refresh.publishDeviceMediaStatuses(target, [second.platformAssetId]));
  await advance(100);
  expect(frames.at(-1)).toEqual([first.id, second.id]);
  expect(frames.flat()).not.toContain('later');
  expect(check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
  const changed = await invalidateDeviceMediaMatches('server', 'account', ['media']);
  await act(async () => refresh.publishDeviceMediaStatuses(target, changed));
  expect(state.mediaIds[first.id]).toBeUndefined();
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[first.id])).toBeUndefined();
  expect(state.mediaIds[second.id]).toBe('later');
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[second.id])).toBe('on-server');
  server.client.account = { id: 'other' };
  await render({ key: 'warm' });
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[second.id])).toBeUndefined();
  expect(state.mediaIds[second.id]).toBeUndefined();
  expect(state.mediaIds[first.id]).toBeUndefined();

  // Expiry can happen offscreen, before a visible job has a chance to publish.
  await cacheVerified([{ item: first, mediaId: 'media' }], 'other');
  await render({ key: 'other' });
  expect(state.statuses[first.id]).toBe('on-server');
  await advance(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  await render({ key: 'other' });
  expect(getDeviceMediaGalleryBadgeStatus(state.statuses[first.id])).toBeUndefined();
  expect(state.mediaIds[first.id]).toBeUndefined();
});

it('keeps a verified pair visible through manual refresh and releases it on a changed answer', async () => {
  const [item] = galleryFixture(1);
  await cacheVerified([{ item, mediaId: 'media' }]);
  const { renderHook, useDeviceMediaGallery, server, check } = await mountDeviceGallery(async () => ({
    permission: { granted: true },
    items: [item],
    nextCursor: null,
  }));
  let state;
  const frames = [];
  const render = renderHook(() => {
    state = useDeviceMediaGallery({ enabled: true, server });
    if (state.items.length) frames.push(state.mediaIds[item.id]);
  });
  await render();
  await act(async () => state.onVisibleDeviceIds([item.id]));
  await advance(100);
  expect(check).not.toHaveBeenCalled();
  await act(async () => state.refresh());
  expect(state.mediaIds[item.id]).toBe('media');
  await advance(100);
  expect(check).toHaveBeenCalledOnce();
  expect(frames.every((mediaId) => mediaId === 'media')).toBe(true);

  check.mockRejectedValueOnce(new Error('offline'));
  await act(async () => state.refresh());
  await advance(100);
  expect(state.statuses[item.id]).toBe('stale');
  expect(state.mediaIds[item.id]).toBe('media');

  check.mockImplementationOnce(async ({ assets }) => response(assets, 'local-only'));
  await act(async () => state.refresh());
  await advance(100);
  expect(state.statuses[item.id]).toBe('local-only');
  expect(state.mediaIds[item.id]).toBeUndefined();
});
