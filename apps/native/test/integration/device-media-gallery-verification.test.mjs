import {
  bytesByUri,
  cacheVerified,
  cancel,
  galleryFixture,
  getAllAsync,
  nativeHash,
  readInfo,
  readsOf,
  storedStatuses,
  target,
} from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { gallerySession } from '../fixtures/device-media-gallery.mjs';
import { response, scopedRunner } from '../fixtures/device-media-sync.mjs';
import { hashDeviceMediaItem } from '@/lib/device-media-library';
import { invalidateDeviceMediaMatches, readDeviceMediaHashes, reconcileServerMedia } from '@/lib/device-media-store';
import { verifyDeviceMedia } from '@/lib/device-media-verification';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  reconcileUnconfirmedUploads,
  saveDeviceMediaStatusCache,
} from '@/utils/device-media-status-cache';

it('publishes small ready batches ahead of a delayed file, drops a fling and reopens warm without reads or requests', async () => {
  const items = galleryFixture(32);
  const slow = items[0];
  slow.components[0].type = 'video';
  const deferred = Promise.withResolvers();
  const digest = nativeHash.getMockImplementation();
  nativeHash.mockImplementation((id, uri, ...args) => (uri === slow.uri ? deferred.promise : digest(id, uri, ...args)));
  const session = gallerySession();
  session.update(items.slice(12));
  await vi.advanceTimersByTimeAsync(10);
  session.update(items.slice(0, 10));
  await vi.advanceTimersByTimeAsync(80);
  expect(session.updates[slow.id].status).toBe('checking');
  expect(session.badge(slow)).toBeUndefined();
  expect(session.badge(items[1])).toBe('on-server');
  expect(session.check.mock.calls.map(([{ assets }]) => assets.length)).toEqual([4, 4, 1]);
  expect(nativeHash.mock.calls.map(([, uri]) => uri)).toEqual([...items.slice(1, 10), slow].map((item) => item.uri));
  session.update([]);
  deferred.resolve('b'.repeat(64));
  await vi.advanceTimersByTimeAsync(10);
  expect(session.check).toHaveBeenCalledTimes(3);
  const statuses = await storedStatuses(items.map((item) => item.platformAssetId));
  expect(statuses.size).toBe(9);
  readInfo.mockClear();
  nativeHash.mockClear();
  const warm = gallerySession();
  warm.update(items.slice(1, 10));
  await vi.advanceTimersByTimeAsync(1);
  expect(warm.badge(items[1])).toBe('on-server');
  await vi.advanceTimersByTimeAsync(99);
  expect(warm.updates[items[1].id]).toMatchObject({ status: 'on-server', mediaId: 'media' });
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(warm.check).not.toHaveBeenCalled();
});

it('keeps fresh lightweight badges during repeated reverse scroll and checks changed companions', async () => {
  const [one, two, companion] = galleryFixture(3);
  const item = { ...one, components: [...one.components, { ...companion.components[0], role: 'raw', size: null }] };
  const session = gallerySession();
  session.update([item, two]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].status).toBe('on-server');
  const calls = session.check.mock.calls.length;
  for (let i = 0; i < 5; i++) {
    session.update([two]);
    session.update([structuredClone(item)]);
    await vi.advanceTimersByTimeAsync(10);
    expect(session.badge(item)).toBe('on-server');
    await vi.advanceTimersByTimeAsync(90);
    expect(session.badge(item)).toBe('on-server');
  }
  expect(session.check).toHaveBeenCalledTimes(calls);
  expect(nativeHash).toHaveBeenCalledTimes(3);
  session.update([]);
  bytesByUri.set(companion.uri, Uint8Array.of(1, 2, 3, 4));
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'local-only'));
  session.update([item]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[item.id].status).toBe('local-only');
  expect(nativeHash).toHaveBeenCalledTimes(4);
});

it('reads only affected visible assets for a burst and drops a delayed check after a commit', async () => {
  const items = galleryFixture(100);
  const session = gallerySession();
  const slow = Promise.withResolvers();
  session.check.mockReturnValueOnce(slow.promise);
  session.update(items.slice(0, 4));
  await vi.advanceTimersByTimeAsync(100);
  getAllAsync.mockClear();
  for (const item of items) {
    await cacheVerified([{ item, mediaId: 'new-' + item.id }]);
    await session.reload([item.platformAssetId]);
  }
  expect(readsOf('statuses').map((args) => JSON.parse(args.at(-1)))).toEqual([['0'], ['1'], ['2'], ['3']]);
  slow.resolve(response(session.check.mock.calls[0][0].assets, 'local-only'));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[items[0].id]).toMatchObject({ status: 'on-server', mediaId: 'new-' + items[0].id });
});

it('keeps failed cache reads and unavailable photos out of local-only results', async () => {
  const [unreadable, missing] = galleryFixture(2);
  const session = gallerySession();
  getAllAsync.mockRejectedValueOnce(new Error('cache unavailable'));
  session.update([unreadable]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(unreadable)).toBe('unknown');
  expect(session.failed).toHaveBeenCalledExactlyOnceWith([unreadable.id]);

  nativeHash.mockResolvedValueOnce(null);
  session.update([unreadable, { ...missing, availability: 'unavailable' }], 'refresh');
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(unreadable)).toBe('unavailable');
  expect(session.badge(missing)).toBe('unavailable');
  expect(session.check).not.toHaveBeenCalled();
});

it('hides provisional evidence during detail reads and keeps stale reasons offline or after a failure', async () => {
  const [item, other] = galleryFixture(2);
  await saveDeviceMediaStatusCache(target, [{ item, status: 'in-server-trash' }]);
  item.components[0].size = null;
  const offline = gallerySession({ online: false });
  offline.update([item, other]);
  await vi.advanceTimersByTimeAsync(100);
  expect(offline.updates[item.id]).toEqual({ status: 'stale', previous: 'in-server-trash' });
  expect(offline.badge(item)).toBe('stale');
  expect(offline.badge(other)).toBeUndefined();
  expect(offline.check).not.toHaveBeenCalled();
  const session = gallerySession();
  session.update([item]);
  readInfo.mockClear();
  await vi.advanceTimersByTimeAsync(15);
  expect(session.updates[item.id]).toEqual({ status: 'checking', previous: 'in-server-trash' });
  expect(session.badge(item)).toBeUndefined();
  expect(readInfo).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(session.badge(item)).toBe('in-server-trash');
  expect(session.check).not.toHaveBeenCalled();
  session.check.mockRejectedValueOnce(new Error('offline'));
  session.update([item], new Set([item.id]));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.failed).toHaveBeenCalledOnce();
  expect(session.updates[item.id]).toEqual({ status: 'stale', previous: 'in-server-trash' });
  session.update([]);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  const reconnect = gallerySession();
  reconnect.update([item]);
  await vi.advanceTimersByTimeAsync(15);
  expect(reconnect.badge(item)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(100);
  expect(reconnect.badge(item)).toBe('on-server');
  expect(reconnect.check).toHaveBeenCalledOnce();
  expect(nativeHash).toHaveBeenCalledOnce();
});

it('publishes the next photo during a stalled first read and abandons obsolete HTTP work on scroll', async () => {
  const [slow, fast, next] = galleryFixture(3);
  const digest = Promise.withResolvers();
  const http = Promise.withResolvers();
  nativeHash.mockReturnValueOnce(digest.promise);
  const session = gallerySession();
  session.update([slow, fast]);
  await vi.advanceTimersByTimeAsync(60);
  expect(session.updates[fast.id].status).toBe('on-server');
  expect(session.updates[slow.id].status).toBe('checking');
  session.check.mockReturnValueOnce(http.promise);
  digest.resolve('a'.repeat(64));
  await vi.advanceTimersByTimeAsync(5);
  expect(session.check).toHaveBeenCalledTimes(2);
  session.update([next]);
  await vi.advanceTimersByTimeAsync(60);
  expect(session.updates[next.id].status).toBe('on-server');
  http.resolve(response(session.check.mock.calls[1][0].assets));
  await vi.advanceTimersByTimeAsync(5);
  expect((await storedStatuses(['0'])).size).toBe(0);
});

it('refreshes only affected matches on Trash, preserving unrelated accounts and component hashes', async () => {
  const [one, two] = galleryFixture(2);
  const session = gallerySession();
  session.update([one, two]);
  await vi.advanceTimersByTimeAsync(100);
  await cacheVerified([{ item: one, mediaId: 'media' }], 'other');
  await invalidateDeviceMediaMatches('server', 'account', ['media']);
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'in-server-trash'));
  await session.reload();
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[one.id].status).toBe('in-server-trash');
  expect((await storedStatuses(['0'], 'other')).get('0').observation).toBeTruthy();
  session.check.mockImplementationOnce(async ({ assets }) => response(assets, 'deleted-on-server'));
  session.update([one, two], new Set([one.id]));
  await vi.advanceTimersByTimeAsync(100);
  expect(session.updates[one.id].status).toBe('deleted-on-server');
  expect(session.updates[two.id].status).toBe('in-server-trash');
  expect(session.check.mock.calls.map(([{ assets }]) => assets.length)).toEqual([2, 2, 1]);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('drops only contradicted matches on content changes, Trash, restore and lost shelf access', async () => {
  const items = galleryFixture(5);
  const records = items.map((item, index) => ({
    item,
    mediaId: 'm' + index,
    shelfId: index === 4 ? 'shared' : 'personal',
    contentVersion: 'same',
    receiptId: 'receipt',
  }));
  await cacheVerified(records);
  await cacheVerified([records[0]], 'other');
  await saveDeviceMediaStatusCache(target, [{ ...records[3], status: 'in-server-trash' }]);
  const reconcile = (evidence, at = Date.now()) => reconcileServerMedia('server', 'account', at, evidence);
  const photo = (id, contentVersion = 'same') => ({ id, type: 'photo', contentVersion, shelfId: 'personal' });
  const changed = { items: [photo('m0', 'different'), { ...photo('m1'), version: 'date-edit' }] };
  expect(await reconcile(changed, 0)).toEqual([]);
  expect(await reconcile(changed)).toEqual(['0']);
  expect(await reconcile(changed)).toEqual([]);
  expect(await reconcile({ items: [photo('m2'), photo('m3')], trash: true })).toEqual(['2']);
  expect(await reconcile({ items: [photo('m3')] })).toEqual(['3']);
  expect(await reconcile({ shelves: ['personal'] })).toEqual(['4']);
  const rows = await storedStatuses(['0', '1', '2', '3', '4']);
  expect([...rows.values()].filter((row) => row.observation).map((row) => row.assetId)).toEqual(['1']);
  expect(rows.get('0').receiptId).toBe('receipt');
  expect(await reconcile({ items: [{ ...photo('m1'), shelfId: 'another' }] })).toEqual(['1']);
  const offline = gallerySession({ online: false });
  offline.update([items[0]]);
  await vi.advanceTimersByTimeAsync(1);
  expect(offline.updates[items[0].id]).toEqual({ status: 'unknown' });
  expect((await storedStatuses(['0'], 'other')).get('0').observation).toBeTruthy();
});

it('reconciles an interrupted batch without invalidating concurrent commits, edits, Trash or another account', async () => {
  const [partial, success, changed, trash] = galleryFixture(4);
  const records = [
    { item: partial, status: 'partially-backed-up' },
    { item: success, status: 'on-server', mediaId: 'committed', receiptId: 'receipt' },
    { item: changed, status: 'local-only' },
    { item: trash, status: 'in-server-trash' },
  ];
  await saveDeviceMediaStatusCache(target, records);
  await saveDeviceMediaStatusCache({ ...target, accountId: 'other' }, records);
  const ids = await reconcileUnconfirmedUploads(target, [partial, success, photo({ id: '2', size: 4 }), trash]);
  expect(ids).toEqual(['0']);
  const rows = await storedStatuses(['0', '1', '2', '3']);
  expect(rows.get('0').observation).toBeNull();
  expect(rows.get('1').receiptId).toBe('receipt');
  for (const id of ['1', '2', '3']) expect(rows.get(id).observation).toBeTruthy();
  expect((await storedStatuses(['0'], 'other')).get('0').observation).toBeTruthy();
  const session = gallerySession();
  session.update([partial, success, changed, trash]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.check.mock.calls.flatMap(([body]) => body.assets.map((asset) => asset.assetId))).toEqual(['0']);
});

it('expires visible answers independently, even if the earliest deadline leaves the viewport', async () => {
  const [first, second] = galleryFixture(2);
  const session = gallerySession();
  session.update([first]);
  await vi.advanceTimersByTimeAsync(1000);
  session.update([first, second]);
  await vi.advanceTimersByTimeAsync(1000);
  session.update([second]);
  await vi.advanceTimersByTimeAsync(DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS - 1500);
  expect(session.check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(session.check.mock.calls.map(([{ assets }]) => assets.map(({ assetId }) => assetId))).toEqual([
    ['0'],
    ['1'],
    ['1'],
  ]);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('rejects a late response for the old version even if the same tile is still visible', async () => {
  const [item] = galleryFixture(1);
  const session = gallerySession();
  const old = Promise.withResolvers();
  session.check.mockReturnValueOnce(old.promise);
  session.update([item]);
  await vi.advanceTimersByTimeAsync(100);
  const edited = photo({ id: '0', modificationTime: 43 });
  session.update([edited]);
  await vi.advanceTimersByTimeAsync(100);
  old.resolve(response(session.check.mock.calls[0][0].assets, 'local-only'));
  await vi.advanceTimersByTimeAsync(1);
  expect(session.updates[item.id].status).toBe('on-server');
  expect((await storedStatuses(['0'])).get('0')).toMatchObject({
    modificationTime: 43,
    status: 'on-server',
  });
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('shares a pending digest with the runner and detaches Gallery without canceling its backup consumer', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  nativeHash.mockReturnValueOnce(deferred.promise);
  const session = gallerySession();
  session.update([item]);
  await vi.advanceTimersByTimeAsync(50);
  const { run, checkDeviceMedia } = scopedRunner([item]);
  const result = run();
  await vi.advanceTimersByTimeAsync(5);
  session.update([]);
  await vi.advanceTimersByTimeAsync(120);
  expect(cancel).not.toHaveBeenCalled();
  deferred.resolve('a'.repeat(64));
  expect((await result).completed).toBe(true);
  expect(nativeHash).toHaveBeenCalledOnce();
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(session.check).not.toHaveBeenCalled();
  expect((await readDeviceMediaHashes(['0'])).size).toBe(1);
});

it('joins pending verification across consumers but isolates accounts, sources and installations', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  const check = vi.fn(({ assets }) => deferred.promise.then(() => response(assets)));
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  const { run, checkDeviceMedia } = scopedRunner([item]);
  const running = run();
  await vi.advanceTimersByTimeAsync(5);
  session.update([]);
  const other = gallerySession({ accountId: 'other' });
  other.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  expect(other.check).toHaveBeenCalledOnce();
  expect(other.updates[item.id].status).toBe('on-server');
  deferred.resolve();
  expect((await running).completed).toBe(true);
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledOnce();
  expect(session.updates[item.id].status).toBe('checking');
  const hash = await hashDeviceMediaItem(item);
  const cached = await verifyDeviceMedia({ ...target, check }, [hash], () => true);
  expect(cached.get(item.id)?.status).toBe('on-server');
  expect(check).toHaveBeenCalledOnce();
  await verifyDeviceMedia({ ...target, installationId: 'new', check }, [hash], () => true);
  await verifyDeviceMedia(
    { ...target, installationId: 'new', check },
    [{ ...hash, item: { ...hash.item, sourceAlbums: [{ id: 'elsewhere' }] } }],
    () => true
  );
  expect(check).toHaveBeenCalledTimes(3);
});

it('ignores a detached check, incomplete matches and a late local-only answer after an upload', async () => {
  const [item] = galleryFixture(1);
  const deferred = Promise.withResolvers();
  const check = vi.fn(({ assets }) => deferred.promise.then(() => response(assets, 'local-only')));
  const session = gallerySession({ check });
  session.update([item]);
  await vi.advanceTimersByTimeAsync(60);
  session.update([]);
  deferred.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect((await storedStatuses(['0'])).size).toBe(0);
  const hash = await hashDeviceMediaItem(item);
  const partial = [
    { ...hash, complete: false },
    { ...hash, componentResults: [] },
  ];
  expect((await verifyDeviceMedia({ ...target, check }, partial, () => true)).size).toBe(0);
  expect(check).toHaveBeenCalledOnce();
  const incomplete = async ({ assets }) => {
    const reply = response(assets);
    reply.results[0].verifiedComponents = 0;
    return reply;
  };
  expect((await verifyDeviceMedia({ ...target, check: incomplete }, [hash], () => true)).size).toBe(0);
  const later = Promise.withResolvers();
  const pending = verifyDeviceMedia(
    { ...target, check: ({ assets }) => later.promise.then(() => response(assets, 'local-only')) },
    [hash],
    () => true
  );
  await vi.advanceTimersByTimeAsync(50);
  await cacheVerified([{ item, mediaId: 'committed' }]);
  later.resolve();
  expect((await pending).get(item.id)).toMatchObject({ status: 'on-server', mediaId: 'committed' });
});
