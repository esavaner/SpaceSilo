import { bytesByUri, cacheVerified, localPhotos, storedStatuses, target } from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { albumMapping, libraryPage, placementWrites, scopedRunner } from '../fixtures/device-media-sync.mjs';
import { acknowledgedPlacement, placementKey, saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';
import { createDefaultSyncProfile } from '@/utils/device-media-sync-state';

function mappedRunner(items) {
  const { run, page } = scopedRunner([]);
  page.mockImplementation(async (options) => libraryPage(options.scope === 'camera-roll' ? [] : items, options));
  const links = new Set();
  const syncMembership = vi.fn(async (_, { photoIds }) => ({
    available: true,
    photoIds: photoIds.filter((id) => links.has(id)),
  }));
  const addPhotos = vi.fn(async (id, { photoIds }) => {
    for (const photoId of photoIds) links.add(photoId);
    return { id, shelfId: 'shelf', deletedAt: null, photoIds };
  });
  const uploadBatch = vi.fn(async (batch, { mapping }) => {
    const results = batch.map((item) => ({
      item,
      status: 'uploaded',
      result: 'uploaded',
      placement: 'placed',
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
    }));
    for (const { item, mediaId, receiptId } of results) {
      links.add(mediaId);
      await cacheVerified([
        {
          item,
          mediaId,
          receiptId,
          placementMappingIds: [placementKey(mapping.id, mapping.targetAlbumId)],
        },
      ]);
    }
    return results;
  });
  const onScopeComplete = vi.fn();
  const reconcile = (mappings) =>
    run({
      profile: { ...createDefaultSyncProfile({ ...target, personalShelfId: 'shelf' }), mappings },
      client: { album: { syncMembership, addPhotos }, gallery: { checkDeviceMedia: vi.fn() } },
      uploadBatch,
      onScopeComplete,
    });
  return { reconcile, links, syncMembership, addPhotos, uploadBatch, onScopeComplete };
}

it.each([1, 205])(
  'checks each target once per page and honors unlinks across runs for %i mapped photos',
  async (count) => {
    const items = localPhotos(count);
    await saveDeviceMediaStatusCache(
      target,
      items.map((item) => ({
        item,
        status: 'local-only',
      }))
    );
    const mapping = albumMapping();
    const overlap = albumMapping('target', 'other');
    const { reconcile, links, syncMembership, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
    const sizes = () => syncMembership.mock.calls.map(([, { photoIds }]) => photoIds.length);
    const pages = count === 1 ? [1] : [100, 100, 5];
    expect((await reconcile([mapping])).summary).toMatchObject({ uploaded: count, attention: 0 });
    expect(sizes()).toEqual([0]);
    expect(placementWrites()).toHaveLength(0);

    vi.clearAllMocks();
    expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: count, attention: 0 });
    expect(sizes()).toEqual(pages);
    expect(placementWrites()).toHaveLength(0);
    expect(uploadBatch).not.toHaveBeenCalled();

    links.delete('0');
    for (let repeat = 0; repeat < 2; repeat++) {
      vi.clearAllMocks();
      expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: count, missingPlacements: 1 });
      expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
      expect(sizes()).toEqual(pages);
      expect(placementWrites()).toHaveLength(0);
      expect(addPhotos).not.toHaveBeenCalled();
      expect(uploadBatch).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    expect((await reconcile([overlap, mapping])).summary.attention).toBe(0);
    expect(sizes()).toEqual(pages);
    expect(addPhotos).toHaveBeenCalledOnce();
    expect(addPhotos.mock.calls[0][1].photoIds).toEqual(['0']);
    expect(placementWrites()).toHaveLength(pages.length);
    expect(uploadBatch).not.toHaveBeenCalled();

    vi.clearAllMocks();
    links.clear();
    expect((await reconcile([mapping, overlap])).summary.missingPlacements).toBe(2 * count);
    expect(sizes()).toEqual(pages);
    expect(addPhotos).not.toHaveBeenCalled();
    expect(placementWrites()).toHaveLength(0);
    expect(uploadBatch).not.toHaveBeenCalled();
  }
);

it('uses fresh upload results only for their own target and keeps a failed placement separate from a receipt', async () => {
  const items = [photo({ id: 'one' }), photo({ id: 'two' })];
  for (const item of items) bytesByUri.set(item.uri, Buffer.from('abc'));
  await saveDeviceMediaStatusCache(
    target,
    items.map((item) => ({ item, status: 'local-only' }))
  );
  const { reconcile, syncMembership, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
  const first = albumMapping('first');
  const second = albumMapping('second');
  uploadBatch.mockImplementationOnce(async () => {
    const results = items.map((item, index) => ({
      item,
      status: 'uploaded',
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
      placement: index ? 'not-in-target-album' : 'placed',
      placementMappingIds: index ? [] : [placementKey(first.id, 'first')],
    }));
    await cacheVerified(results);
    return results;
  });
  const result = await reconcile([first, second]);
  expect(result.summary).toMatchObject({ uploaded: 2, missingPlacements: 1 });
  expect(onScopeComplete.mock.calls.map(([, , outcome]) => outcome.health)).toEqual([
    'healthy',
    'attention',
    'healthy',
  ]);
  expect(syncMembership.mock.calls.map(([id, dto]) => [id, dto.photoIds])).toEqual([
    ['first', []],
    ['second', ['one', 'two']],
  ]);
  expect(addPhotos).toHaveBeenCalledOnce();
  expect(addPhotos.mock.calls[0][0]).toBe('second');
  expect(uploadBatch).toHaveBeenCalledOnce();
  expect(placementWrites()).toHaveLength(1);
});

it('deduplicates media IDs while keeping acknowledgements specific to each account, target and version', async () => {
  const items = [photo({ id: 'one' }), photo({ id: 'two' })];
  const mapping = albumMapping();
  const records = items.map((item) => ({ item, mediaId: 'media', receiptId: 'receipt' }));
  const history = [placementKey(mapping.id, mapping.targetAlbumId)];
  await cacheVerified([{ ...records[0], placementMappingIds: history }], 'other');
  await cacheVerified([
    { ...records[0], placementMappingIds: [placementKey(mapping.id, 'different')] },
    { ...records[1], item: photo({ id: 'two', size: 2 }), placementMappingIds: history },
  ]);
  await cacheVerified(records);
  const { reconcile, syncMembership, addPhotos, uploadBatch } = mappedRunner(items);
  expect((await reconcile([mapping])).summary.attention).toBe(0);
  expect(syncMembership.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([['media']]);
  expect(addPhotos.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([['media']]);
  const rows = await storedStatuses(['one', 'two']);
  for (const row of rows.values()) expect(acknowledgedPlacement(row.placementMappingIds, mapping)).toBe(true);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('checks empty targets once and reports missing sources, deleted targets and revoked access', async () => {
  const { reconcile, syncMembership, onScopeComplete, uploadBatch } = mappedRunner([]);
  syncMembership.mockResolvedValueOnce({ available: false, photoIds: [] }).mockRejectedValueOnce({ status: 403 });
  const result = await reconcile([
    albumMapping('source', 'missing'),
    albumMapping('gone'),
    albumMapping('denied'),
    albumMapping(),
    albumMapping(),
  ]);
  expect(result.summary.incompleteScopes).toBe(3);
  expect(syncMembership.mock.calls.map(([id]) => id)).toEqual(['gone', 'denied', 'target']);
  expect(onScopeComplete.mock.calls.slice(1).map(([, , outcome]) => outcome.error)).toEqual([
    'sync.sourceMissing',
    'sync.albumMissing',
    'sync.albumMissing',
    null,
    null,
  ]);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('keeps verified items and only acknowledges confirmed links after a cross-shelf rejection or remote Trash', async () => {
  const items = ['present', 'moved', 'trash'].map((id) => photo({ id }));
  const mapping = albumMapping();
  await saveDeviceMediaStatusCache(
    target,
    items.map((item) => ({
      item,
      mediaId: item.platformAssetId,
      receiptId: 'receipt',
      status: item.platformAssetId === 'trash' ? 'in-server-trash' : 'on-server',
    }))
  );
  const { reconcile, links, addPhotos, uploadBatch, onScopeComplete } = mappedRunner(items);
  links.add('present');
  addPhotos.mockRejectedValueOnce({ status: 400, message: 'api.albumsShelfMismatch' });
  expect((await reconcile([mapping])).summary).toMatchObject({ deduplicated: 2, missingPlacements: 1, excluded: 1 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
  expect(addPhotos.mock.calls[0][1].photoIds).toEqual(['moved']);
  const rows = await storedStatuses(['present', 'moved', 'trash']);
  expect(rows.get('present').placementMappingIds).toHaveLength(1);
  expect(rows.get('moved')).toMatchObject({ status: 'on-server', receiptId: 'receipt', placementMappingIds: [] });
  expect(rows.get('trash').placementMappingIds).toHaveLength(0);
  expect(uploadBatch).not.toHaveBeenCalled();
});

it('rechecks an interrupted add before retrying and respects an unlink after a status refresh', async () => {
  const item = photo();
  const mapping = albumMapping();
  await cacheVerified([{ item, mediaId: 'media', receiptId: 'receipt' }]);
  const { reconcile, links, addPhotos, uploadBatch, onScopeComplete } = mappedRunner([item]);
  addPhotos.mockImplementationOnce(async () => {
    links.add('media');
    throw new TypeError('offline');
  });
  expect(await reconcile([mapping])).toMatchObject({ completed: false, waiting: true });
  expect(onScopeComplete).toHaveBeenCalledOnce(); // Camera Roll only
  expect(placementWrites()).toHaveLength(0);
  expect((await reconcile([mapping])).summary.attention).toBe(0);
  expect(placementWrites()).toHaveLength(1);
  links.clear();
  await saveDeviceMediaStatusCache(target, [{ item, status: 'on-server', mediaId: 'media' }]);
  expect((await reconcile([mapping])).summary.missingPlacements).toBe(1);
  expect(addPhotos).toHaveBeenCalledOnce();
  expect(uploadBatch).not.toHaveBeenCalled();
});
