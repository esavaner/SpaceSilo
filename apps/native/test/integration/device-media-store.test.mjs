import {
  bytesByUri,
  db,
  loadStatus,
  path,
  readBytes,
  readInfo,
  runAsync,
  storage,
  storedStatuses,
  target,
  withCompanion,
} from '../fixtures/device-media-ledger.mjs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { albumMapping, scopedRunner } from '../fixtures/device-media-sync.mjs';
import * as library from '@/lib/device-media-library';
import {
  readDeviceMediaHashes,
  readDeviceMediaUploadQueue,
  writeDeviceMediaPlacements,
  writeDeviceMediaUploadQueue,
} from '@/lib/device-media-store';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import {
  acknowledgedPlacement,
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  getDeviceMediaStatusVersion,
  placementKey,
  saveDeviceMediaStatusCache,
} from '@/utils/device-media-status-cache';

it('isolates accounts, merges acknowledgements, and invalidates verified status on size or timestamp changes', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  bytesByUri.set('file:///new.jpg', Uint8Array.of(1, 2, 3));
  const result = { item, status: 'on-server', mediaId: 'media', receiptId: 'receipt' };
  const keys = ['a', 'b', 'c'].map((album) => placementKey('m-' + album, album));
  for (const key of keys.slice(0, 2)) {
    await saveDeviceMediaStatusCache(target, [{ ...result, placementMappingIds: [key] }]);
  }
  const row = { assetId: item.platformAssetId, version: getDeviceMediaStatusVersion(item), mediaId: 'media' };
  await writeDeviceMediaPlacements('server', 'account', [row], keys[2]);
  for (const mismatch of [{ version: 'old' }, { mediaId: 'other' }]) {
    await writeDeviceMediaPlacements('server', 'account', [{ ...row, ...mismatch }], placementKey('m-d', 'd'));
  }
  expect((await loadStatus(photo({ uri: 'file:///new.jpg' }))).get(item.id)).toMatchObject({
    status: 'on-server',
    mediaId: 'media',
    receiptId: 'receipt',
    placementMappingIds: keys,
    lastVerifiedAt: expect.any(Number),
  });
  expect((await loadStatus(item, { serverId: 'another-server' })).size).toBe(0);
  expect((await loadStatus(item, { accountId: 'another-account' })).size).toBe(0);
  expect((await loadStatus(item, { installationId: 'other' })).size).toBe(0);
  const history = (await loadStatus(item)).get(item.id).placementMappingIds;
  expect(acknowledgedPlacement(history, { id: 'm-a', targetAlbumId: 'a' })).toBe(true);
  expect(acknowledgedPlacement(history, { id: 'new-mapping', targetAlbumId: 'a' })).toBe(false);
  expect((await loadStatus(photo({ modificationTime: 50 }))).size).toBe(0);
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3, 4));
  for (const size of [4, null]) expect((await loadStatus(photo({ size }))).size).toBe(0);
});

it('keeps upload sessions across connections without storing transient percentages', async () => {
  await writeDeviceMediaUploadQueue(
    [
      {
        id: 'transfer',
        progress: 49,
        status: 'uploading',
        sessionId: 'session',
      },
    ],
    []
  );
  const other = new DatabaseSync(path);
  try {
    expect(other.prepare('PRAGMA journal_mode').get().journal_mode).toBe('wal');
    expect(db.prepare('PRAGMA busy_timeout').get().timeout).toBe(5000);
    const { item } = other.prepare('SELECT item FROM upload_queue').get();
    expect(JSON.parse(item)).toEqual({
      id: 'transfer',
      status: 'uploading',
      sessionId: 'session',
    });
    await writeDeviceMediaUploadQueue([], ['transfer']);
    expect(other.prepare('SELECT item FROM upload_queue').get()).toBeUndefined();
  } finally {
    other.close();
  }
});

function placedPhoto(item) {
  return {
    item,
    status: 'on-server',
    mediaId: 'media',
    receiptId: 'receipt',
    placementMappingIds: ['mapping'],
  };
}

it('retains older Live Photo hashes, unrelated rows and queued sessions across scoped runs and expiry', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  const outside = photo({ id: 'outside' });
  for (const component of [...live.components, ...outside.components]) {
    bytesByUri.set(component.uri, new Uint8Array(component.size));
  }
  const { run, checkDeviceMedia } = scopedRunner([live]);
  const measure = async () => {
    vi.clearAllMocks();
    expect((await run()).completed).toBe(true);
    return {
      bytes: readBytes.mock.calls.reduce((sum, [length]) => sum + length, 0),
      metadata: readInfo.mock.calls.length,
      writes: runAsync.mock.calls.length,
      checks: checkDeviceMedia.mock.calls.length,
    };
  };
  const cold = await measure();
  await library.hashDeviceMediaItem(outside);
  const record = placedPhoto(live);
  await saveDeviceMediaStatusCache(target, [record, { ...record, item: outside }]);
  await saveDeviceMediaStatusCache({ ...target, accountId: 'other' }, [{ ...record, mediaId: 'other-media' }]);
  const queued = { id: 'active', status: 'uploading', sessionId: 'session' };
  await writeDeviceMediaUploadQueue([queued], []);
  const older = Date.now() - 60000;
  db.prepare('UPDATE statuses SET lastVerifiedAt = ?').run(older);
  const ids = ['one', 'one:live-photo-video', 'outside'];
  const hashes = await readDeviceMediaHashes(ids);
  const other = await storedStatuses(ids, 'other');
  const saved = await storedStatuses(ids);
  const warm = await measure();
  const repeat = await measure();
  expect(await readDeviceMediaHashes(ids)).toEqual(hashes);
  expect(await storedStatuses(ids)).toEqual(saved);
  db.prepare("UPDATE statuses SET lastVerifiedAt = ? WHERE accountId = 'account' AND assetId = 'one'").run(
    older - DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
  );
  const expired = await measure();
  expect(cold).toEqual({ bytes: 7, metadata: 0, writes: 2, checks: 1 });
  expect(warm).toEqual({ bytes: 0, metadata: 0, writes: 0, checks: 0 });
  expect(repeat).toEqual(warm);
  expect(expired).toEqual({ bytes: 0, metadata: 0, writes: 1, checks: 1 });
  expect(hashes.size).toBe(3);
  expect(await readDeviceMediaHashes(ids)).toEqual(hashes);
  expect(await storedStatuses(ids, 'other')).toEqual(other);
  const current = await storedStatuses(ids);
  expect(current.get('outside')).toEqual(saved.get('outside'));
  expect(current.get('one')).toEqual({ ...saved.get('one'), lastVerifiedAt: expect.any(Number) });
  expect(await readDeviceMediaUploadQueue()).toEqual([queued]);
});

it('rechecks edits, role changes, additions and removals across mappings, hashing only new component versions', async () => {
  const paired = withCompanion('paired-video', 'video');
  const moved = withCompanion('paired-video', 'video');
  moved.components[1].uri = 'file:///moved.mov';
  moved.components[1].size = null;
  const edited = withCompanion('paired-video', 'video', 43);
  const raw = withCompanion('raw', 'raw');
  const original = photo({ id: 'one' });
  const pages = [paired, moved, edited, withCompanion('live-photo-video', 'video', 43), original, raw];
  for (const component of pages.flatMap((item) => item.components)) {
    bytesByUri.set(component.uri, new Uint8Array(component.size ?? 4));
  }
  const mappings = pages.slice(1).map((_, index) => albumMapping(String(index)));
  const { run, page, checkDeviceMedia } = scopedRunner([], mappings);
  for (const item of pages) {
    page.mockResolvedValueOnce({ items: [item], permission: { granted: true }, hasMore: false });
  }
  expect((await run()).completed).toBe(true);
  expect(checkDeviceMedia.mock.calls.map(([{ assets }]) => assets[0].components.map(({ role }) => role))).toEqual([
    ['main', 'paired-video'],
    ['main', 'paired-video'],
    ['main', 'paired-video'],
    ['main'],
    ['main', 'sidecar:dng'],
  ]);
  expect(readBytes.mock.calls).toEqual([[3], [4], [4], [4]]);
  const differentFormat = withCompanion('raw', 'raw');
  differentFormat.components[1].filename = 'one.nef';
  expect((await loadStatus(raw)).size).toBe(1);
  for (const item of [
    original,
    differentFormat,
    withCompanion('raw', 'raw', 44),
    withCompanion('paired-video', 'raw'),
  ]) {
    expect((await loadStatus(item)).size).toBe(0);
  }
  const resized = withCompanion('raw', 'raw');
  resized.components[1].size = null;
  bytesByUri.set(resized.components[1].uri, new Uint8Array(5));
  page.mockResolvedValueOnce({ items: [resized], permission: { granted: true }, hasMore: false });
  await run();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(6);
  expect(readBytes.mock.calls.slice(4)).toEqual([[5]]);
});

it('resolves lightweight companions before the cache accepts a verified result', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  await saveDeviceMediaStatusCache(target, [{ item: live, status: 'on-server' }]);
  const lightweight = {
    ...live,
    components: live.components.map((component) => ({
      ...component,
      platform: 'ios',
      size: null,
      detailsResolved: false,
    })),
  };
  using resolve = vi.spyOn(library, 'resolveDeviceMediaItemVersionDetails');
  resolve
    .mockResolvedValueOnce(live)
    .mockResolvedValueOnce(withCompanion('live-photo-video', 'one:live-photo-video', 43))
    .mockResolvedValueOnce(lightweight);
  expect((await loadStatus(lightweight)).size).toBe(1);
  expect((await loadStatus(lightweight)).size).toBe(0);
  expect((await loadStatus(lightweight)).size).toBe(0);
});

it('does not reuse a status or hash with an unknown companion modification time', async () => {
  const item = withCompanion('raw', 'raw', null);
  for (const component of item.components) bytesByUri.set(component.uri, new Uint8Array(component.size));
  await saveDeviceMediaStatusCache(target, [{ item, status: 'on-server' }]);
  await library.hashDeviceMediaItem(item);
  const hashed = await library.hashDeviceMediaItem(item);
  expect(hashed.componentResults.map(({ result }) => result.status)).toEqual(['cached', 'hashed']);
  expect((await loadStatus(item)).size).toBe(0);
});

it('retains the ledger when scans are limited, incomplete, interrupted, resumed or missing an album', async () => {
  const outside = photo({ id: 'outside' });
  bytesByUri.set(outside.uri, Uint8Array.of(1, 2, 3));
  await library.hashDeviceMediaItem(outside);
  await saveDeviceMediaStatusCache(target, [{ item: outside, status: 'on-server' }]);
  const { run, page } = scopedRunner([], [{ sourceAlbumId: 'missing' }]);
  const limited = { items: [], permission: { granted: true, accessPrivileges: 'limited' } };
  page
    .mockResolvedValueOnce(limited)
    .mockResolvedValueOnce({ ...limited, hasMore: true, nextCursor: null })
    .mockResolvedValueOnce({ ...limited, error: 'enumeration-failed' });
  runAsync.mockClear();
  await run();
  await run();
  await run();
  await run({ shouldContinue: () => false });
  await run({ startScopeIndex: 1 });
  expect(runAsync).not.toHaveBeenCalled();
  expect((await readDeviceMediaHashes(['outside'])).size).toBe(1);
  expect((await storedStatuses(['outside'])).size).toBe(1);
});

it('shares one SecureStore read across concurrent and subsequent installation ID lookups', async () => {
  storage.get.mockResolvedValue('installation');
  await expect(Promise.all([getDeviceMediaInstallationId(), getDeviceMediaInstallationId()])).resolves.toEqual([
    'installation',
    'installation',
  ]);
  await expect(getDeviceMediaInstallationId()).resolves.toBe('installation');
  expect(storage.get).toHaveBeenCalledTimes(1);
});
