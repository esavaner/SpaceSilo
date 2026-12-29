import {
  bytesByUri,
  cacheVerified,
  cameraRollMembers,
  contentSize,
  db,
  galleryFixture,
  getAllAsync,
  localPhotos,
  nativeHash,
  readInfo,
  readsOf,
  target,
  withCompanion,
} from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { gallerySession, mountDeviceGallery } from '../fixtures/device-media-gallery.mjs';
import { response, scopedRunner } from '../fixtures/device-media-sync.mjs';
import { advance } from '../fixtures/react-root.mjs';
import { findGalleryReservations, restoreGalleryPairs } from '@/lib/device-media-gallery';
import * as refresh from '@/lib/device-media-refresh';
import { invalidateDeviceMediaMatches, reconcileServerMedia } from '@/lib/device-media-store';
import { DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS, saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';
import { galleryChecks } from '@/utils/gallery-timeline';

it('restores only fresh complete SQLite pairs for this installation, source and signed-in target', async () => {
  const [main, raw, other] = galleryFixture(3);
  const full = { ...main, components: [...main.components, { ...raw.components[0], role: 'raw' }] };
  const light = { ...full, components: full.components.map((part) => ({ ...part, size: null })) };
  await cacheVerified([{ item: full, mediaId: 'remote' }]);
  const restore = (item = light, context = {}, active = () => true) =>
    restoreGalleryPairs({ ...target, ...context }, [item], active);
  expect(await restore()).toMatchObject({ [main.id]: { status: 'on-server', mediaId: 'remote' } });
  expect(readInfo).toHaveBeenCalledTimes(2);
  readInfo.mockClear();
  for (const key of ['installationId', 'serverId', 'accountId'])
    expect(await restore(light, { [key]: 'other' })).toEqual({});
  expect(await restore({ ...light, sourceAlbums: [{ id: 'moved' }] })).toEqual({});
  expect(await restore({ ...light, availability: 'unavailable' })).toEqual({});
  expect(await restore(light, {}, () => false)).toEqual({});
  expect(await restore({ ...other, filename: main.filename })).toEqual({});
  expect(await restore(main)).toEqual({});
  expect(readInfo).not.toHaveBeenCalled();
  bytesByUri.set(raw.uri, Uint8Array.of(0, 1, 2, 3));
  expect(await restore()).toEqual({});
  bytesByUri.delete(raw.uri);
  expect(await restore()).toEqual({});
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  expect(await restore(full)).toEqual({});
  for (const status of ['in-server-trash', 'deleted-on-server', 'partially-backed-up', 'on-server']) {
    await saveDeviceMediaStatusCache(target, [
      { item: full, status, mediaId: status === 'on-server' ? null : 'remote' },
    ]);
    expect(await restore(full)).toEqual({});
  }
  expect(nativeHash).not.toHaveBeenCalled();
});

it('shares a pending size lookup between page restoration and a visible check', async () => {
  const [item] = galleryFixture(1);
  await cacheVerified([{ item, mediaId: 'remote' }]);
  const light = { ...item, components: [{ ...item.components[0], uri: 'content://1', size: null }] };
  const slow = Promise.withResolvers();
  contentSize.mockReturnValueOnce(slow.promise);
  const pending = restoreGalleryPairs(target, [light], () => true);
  const session = gallerySession();
  session.update([light]);
  await vi.advanceTimersByTimeAsync(100);
  slow.resolve(3);
  expect((await pending)[item.id].mediaId).toBe('remote');
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].mediaId).toBe('remote');
  expect(contentSize).toHaveBeenCalledOnce();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(session.check).not.toHaveBeenCalled();
});

it('overlaps a bounded number of pair reads and drops invalidated or interrupted work', async () => {
  const items = galleryFixture(12).map((item) => ({
    ...item,
    components: [{ ...item.components[0], uri: 'content://' + item.platformAssetId }],
  }));
  await cacheVerified(items.map((item) => ({ item, mediaId: item.id })));
  const light = items.map((item) => ({ ...item, components: [{ ...item.components[0], size: null }] }));
  const slow = Promise.withResolvers();
  const rest = Promise.withResolvers();
  contentSize.mockImplementationOnce(() => slow.promise).mockImplementation(() => rest.promise);
  const active = new Set(light);
  const pending = restoreGalleryPairs(target, light, (item) => active.has(item));
  await vi.advanceTimersByTimeAsync(1);
  expect(contentSize).toHaveBeenCalledTimes(4);
  active.delete(light[0]);
  slow.resolve(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(contentSize).toHaveBeenCalledTimes(5);
  active.clear();
  rest.resolve(3);
  expect(await pending).toEqual({});
  expect(contentSize).toHaveBeenCalledTimes(5);
  expect(readsOf('statuses')).toHaveLength(1);
  expect(nativeHash).not.toHaveBeenCalled();
});

it('publishes the known pair in a page without waiting for a different file to resolve', async () => {
  const [first, other] = galleryFixture(2);
  const slow = { ...first, components: [{ ...first.components[0], uri: 'content://first' }] };
  await cacheVerified([slow, other].map((item) => ({ item, mediaId: item.id })));
  const delayed = Promise.withResolvers();
  contentSize.mockReturnValueOnce(delayed.promise);
  const ready = vi.fn();
  const result = restoreGalleryPairs(
    target,
    [{ ...slow, components: [{ ...slow.components[0], size: null }] }, other],
    () => true,
    ready
  );
  await vi.advanceTimersByTimeAsync(800);
  expect(ready).toHaveBeenCalledExactlyOnceWith({ [other.id]: expect.objectContaining({ mediaId: other.id }) });
  delayed.resolve(3);
  expect(Object.keys(await result).sort()).toEqual([first.id, other.id]);
});

it('looks up Gallery matches and updates affected assets without scanning every status', async () => {
  const { serverId, accountId } = target;
  const plan = () => {
    const [sql, ...args] = getAllAsync.mock.lastCall;
    return db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(...args)
      .map(({ detail }) => detail);
  };
  await findGalleryReservations(target, ['copy'], new Set());
  expect(plan()).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/SEARCH statuses USING .*statuses_matches .*mediaId=\?/),
      expect.stringMatching(/SEARCH statuses USING .*statuses_moves .*<expr>=\?/),
    ])
  );
  const byAsset = expect.stringContaining(
    'SEARCH statuses USING PRIMARY KEY (serverId=? AND accountId=? AND assetId=?)'
  );
  await reconcileServerMedia(serverId, accountId, Date.now(), { items: [{ type: 'photo', id: 'copy' }] });
  expect(plan()).toContainEqual(byAsset);
  await invalidateDeviceMediaMatches(serverId, accountId, ['copy']);
  expect(plan()).toContainEqual(byAsset);
});

it('leaves deleted, inaccessible, changed and out-of-scope originals visible on the server', async () => {
  const items = galleryFixture(8);
  const ids = items.map((item, index) => 'm' + index);
  await cacheVerified(items.map((item, i) => ({ item, mediaId: ids[i] })));
  const member = (id, fields = {}) => ({
    id,
    uri: 'file:///sdcard/DCIM/Camera/' + id + '.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: 'primary:volume:1:1',
    ...fields,
  });
  cameraRollMembers.mockResolvedValue([
    member('0'),
    member('2', { uri: 'file:///sdcard/Download/2.jpg' }),
    member('3', { modificationTime: 43 }),
    member('4', { size: 4 }),
    member('5', { albumId: 'other' }),
  ]);
  const find = (context = {}) => findGalleryReservations({ ...target, ...context }, ids.slice(0, 7), new Set(['6']));
  for (const key of ['installationId', 'serverId', 'accountId']) expect((await find({ [key]: 'other' })).size).toBe(0);
  expect(cameraRollMembers).not.toHaveBeenCalled();
  expect([...(await find()).keys()]).toEqual(['m0']);
  expect(cameraRollMembers.mock.calls[0][0].sort()).toEqual(['0', '1', '2', '3', '4', '5']);
  await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['m0']);
  expect((await find()).size).toBe(0);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  cameraRollMembers.mockClear();
  expect((await find()).size).toBe(0);
  expect(cameraRollMembers).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it.each(['in-server-trash', 'deleted-on-server'])(
  'keeps moved display evidence separate from %s across relaunch and sync',
  async (status) => {
    const [item] = localPhotos(1);
    readInfo.mockReturnValue(42);
    const movedTo = { mediaId: 'moved', shelfId: 'family', contentVersion: 'all-files' };
    const { run, checkDeviceMedia } = scopedRunner([item]);
    checkDeviceMedia.mockImplementation(async ({ assets }) => ({
      personalShelfId: 'home',
      results: response(assets, status).results.map((result) => ({
        ...result,
        movedTo,
        ...(status === 'in-server-trash' && { mediaId: 'source', shelfId: 'home', contentVersion: 'personal' }),
      })),
    }));
    const uploadBatch = vi.fn();
    for (let pass = 0; pass < 2; pass++) {
      expect((await run({ uploadBatch })).summary).toMatchObject({ excluded: 1, uploaded: 0, deduplicated: 0 });
    }
    expect(checkDeviceMedia).toHaveBeenCalledOnce();
    expect(uploadBatch).not.toHaveBeenCalled();
    const restore = (context = {}, photo = item) => restoreGalleryPairs({ ...target, ...context }, [photo], () => true);
    expect((await restore())[item.id]).toMatchObject({ status, movedTo });
    expect((await restore())[item.id].mediaId).toBeUndefined();
    for (const key of ['installationId', 'serverId', 'accountId'])
      expect(await restore({ [key]: 'other' })).toEqual({});
    expect(await restore({}, { ...item, modificationTime: 1234 })).toEqual({});
    cameraRollMembers.mockResolvedValue([
      {
        id: '0',
        uri: 'file:///sdcard/DCIM/Camera/0.jpg',
        size: 3,
        modificationTime: 42,
        changeVersion: 'primary:volume:1:1',
      },
    ]);
    const reservations = await findGalleryReservations(target, ['moved', 'source'], new Set());
    expect([...reservations.keys()]).toEqual(['moved']);
    expect(reservations.get('moved')).toMatchObject({ movedShelfId: 'family', movedVersion: 'all-files' });
    const remote = { id: 'moved', type: 'photo', shelfId: 'family', contentVersion: 'all-files' };
    const reconcile = (evidence) => reconcileServerMedia('server', 'account', Date.now(), evidence);
    expect(await reconcile({ items: [remote] })).toEqual([]);
    expect(await reconcile({ items: [] })).toEqual([]);
    for (const evidence of [
      { items: [{ ...remote, contentVersion: 'edited' }] },
      { items: [remote], trash: true },
      { shelves: ['home'] },
    ]) {
      expect(await reconcile(evidence)).toEqual(['0']);
      expect(await restore()).toEqual({});
      await run({ uploadBatch });
    }
    expect(await invalidateDeviceMediaMatches('server', 'account', ['moved'])).toEqual(['0']);
    expect(await restore()).toEqual({});
    expect(uploadBatch).not.toHaveBeenCalled();
  }
);

it('rechecks a suppressed receipt when returning from Trash even after the destination disappeared', async () => {
  const [item] = galleryFixture(1);
  const movedTo = { mediaId: 'family-photo', shelfId: 'family', contentVersion: 'same' };
  const check = vi.fn(async ({ assets }) => ({
    personalShelfId: 'personal',
    results: response(assets, 'in-server-trash').results.map((result) => ({
      ...result,
      receiptId: 'receipt',
      movedTo,
    })),
  }));
  await saveDeviceMediaStatusCache(target, [
    { item, status: 'in-server-trash', receiptId: 'receipt', mediaId: 'personal-photo' },
  ]);
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.updates[item.id]).toMatchObject({ status: 'in-server-trash', movedTo });
  session.update([]);
  session.update([item]);
  await vi.advanceTimersByTimeAsync(150);
  expect(check).toHaveBeenCalledOnce();
});

it('keeps an off-page server photo visible after a same-size edit to its companion', async () => {
  const item = withCompanion('raw', 'other');
  await cacheVerified([{ item, mediaId: 'copy' }]);
  const members = item.components.map(({ platformAssetId: id, filename, size, modificationTime, changeVersion }) => ({
    id,
    uri: 'file:///sdcard/DCIM/Camera/' + filename,
    size,
    modificationTime,
    changeVersion,
  }));
  cameraRollMembers.mockResolvedValue(members);
  const find = () => findGalleryReservations(target, ['copy'], new Set());
  expect((await find()).has('copy')).toBe(true);
  expect(cameraRollMembers.mock.lastCall[0].sort()).toEqual(['one', 'other']);
  members[1].changeVersion += ':edit';
  expect((await find()).has('copy')).toBe(false);
  expect(nativeHash).not.toHaveBeenCalled();
});

it('reuses Gallery reservations until pairing evidence changes', async () => {
  const [first] = galleryFixture(1);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const read = vi.fn(() => 'copy');
  const index = [
    {
      get id() {
        return read();
      },
      type: 'photo',
      serverId: target.serverId,
      time: 1,
    },
  ];
  const device = {
    items: [first],
    permission: { granted: true },
    statuses: {},
    timeline: [{ id: first.id, assetId: first.platformAssetId, time: 1 }],
    mediaIds: { [first.id]: 'copy' },
  };
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations({ ...device, mediaIds: { ...device.mediaIds } }, server, [], 'home', index);
  });
  await render();
  expect([...state.reserved]).toEqual(['copy']);
  read.mockClear();
  await render();
  expect(read).not.toHaveBeenCalled();
  device.mediaIds = {};
  device.statuses[first.id] = 'local-only';
  await render();
  expect(state.reserved.size).toBe(0);
});

it('drops late Gallery reservations after a permission change, invalidation or account switch', async () => {
  const [first, later] = galleryFixture(2);
  const member = {
    id: '1',
    uri: 'file:///sdcard/DCIM/Camera/1.jpg',
    size: 3,
    modificationTime: 42,
    changeVersion: first.changeVersion,
  };
  await cacheVerified([{ item: later, mediaId: 'copy' }]);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const photos = [{ id: 'copy', type: 'photo', serverId: target.serverId }];
  const device = { items: [first], hasMore: true, permission: { granted: true }, statuses: {}, mediaIds: {} };
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(delayed.promise).mockResolvedValue([member]);
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations(device, server, photos);
  });
  await render();
  expect(state.pending).toBe(true);
  server.client.account = { id: 'other' };
  await render();
  await act(async () => delayed.resolve([member]));
  expect(state.reserved.size).toBe(0);
  server.client.account = { id: target.accountId };
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  device.items = [];
  device.permission.granted = false;
  await render();
  expect(state.reserved.size).toBe(0);
  device.items = [{ ...first }];
  device.permission.granted = true;
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  cameraRollMembers.mockResolvedValueOnce([]);
  device.revision = 1;
  await render();
  expect(state.reserved.has('copy')).toBe(false);
  device.items = [{ ...first }];
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  const beforeRefresh = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(beforeRefresh.promise).mockResolvedValueOnce([]);
  device.revision++;
  await render();
  expect(state.pending).toBe(true);
  device.revision++;
  await render();
  await act(async () => beforeRefresh.resolve([member]));
  expect(state.reserved.size).toBe(0);
  device.revision++;
  device.items = [{ ...first }];
  await render();
  expect(state.reserved.has('copy')).toBe(true);
  const changed = await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['copy']);
  await act(async () => refresh.publishDeviceMediaStatuses(target, changed));
  expect(state.reserved.size).toBe(0);
});

it('releases unrelated rows before membership finishes and keeps a candidate until its check settles', async () => {
  const [first, later] = galleryFixture(2);
  await cacheVerified([{ item: later, mediaId: 'known' }]);
  const { renderHook, useGalleryPairReservations, server } = await mountDeviceGallery();
  const delayed = Promise.withResolvers();
  cameraRollMembers.mockReturnValueOnce(delayed.promise);
  const device = { items: [first], hasMore: true, permission: { granted: true }, statuses: {}, mediaIds: {} };
  const remote = (id, name, shelfId = 'home') => ({ id, name, type: 'photo', shelfId, serverId: target.serverId });
  const photos = [
    remote('known', 'renamed.jpg'),
    remote('other', 'unrelated.jpg'),
    remote('plausible', first.filename),
    remote('family', first.filename, 'shared'),
    { ...remote('second', first.filename), serverId: 'different' },
  ];
  let state;
  const render = renderHook(() => {
    state = useGalleryPairReservations(device, server, photos, 'home');
  });
  await render();
  expect([...state.reserved]).toEqual(['known', 'plausible']);
  await advance(230);
  photos.push(remote('more', 'unrelated-2.jpg'));
  await render();
  expect([...state.reserved]).toEqual(['known', 'plausible']);
  await advance(80);
  expect([...state.reserved]).toEqual(['plausible']);
  await advance(150);
  expect([...state.reserved]).toEqual(['plausible']);
  expect([...galleryChecks(state.checks).keys()]).toEqual([first.id]);
  device.statuses[first.id] = 'local-only';
  await render();
  expect(state.reserved.size).toBe(0);
  expect(cameraRollMembers).toHaveBeenCalledOnce();
  await act(async () =>
    delayed.resolve([
      {
        id: '1',
        uri: 'file:///sdcard/DCIM/Camera/1.jpg',
        size: 3,
        modificationTime: 42,
        changeVersion: 'primary:volume:1:1',
      },
    ])
  );
  expect([...state.reserved]).toEqual(['known']);
  device.items.push(later);
  device.hasMore = false;
  device.restoring = new Set(['1']);
  await render();
  expect([...state.reserved]).toEqual(['known']);
  device.restoring.clear();
  await render();
  expect(state.reserved.size).toBe(0);
});
