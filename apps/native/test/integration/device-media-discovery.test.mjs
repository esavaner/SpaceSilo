import {
  bytesByUri,
  cacheVerified,
  cameraRollMembers,
  db,
  galleryFixture,
  loadStatus,
  nativeHash,
  platform,
  readBytes,
  readInfo,
  target,
  withCompanion,
} from '../fixtures/device-media-ledger.mjs';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { gallerySession } from '../fixtures/device-media-gallery.mjs';
import {
  albumMapping,
  discoveryHistory,
  fullPermission,
  libraryPage,
  response,
  scopedRunner,
} from '../fixtures/device-media-sync.mjs';
import { stubNativeModule } from '../fixtures/native-module.mjs';
import { phoneCompanions } from '../../../shared/test/phone-companions';
import { restoreGalleryPairs } from '@/lib/device-media-gallery';
import * as library from '@/lib/device-media-library';
import { invalidateDeviceMediaMatches } from '@/lib/device-media-store';
import { openSyncProgress } from '@/lib/device-media-sync-progress';
import { runDeviceMediaSync } from '@/lib/device-media-sync-runner';
import { buildDeviceMediaUploadRequest } from '@/lib/device-media-upload';
import { DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS, saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';
import { createDefaultSyncProfile } from '@/utils/device-media-sync-state';

// Use provider rows, not pre-grouped items. Exercise the real check and transfer
// builders and the same SQLite checkpoint across changes and restarts.
function phoneLibrary(rows) {
  const permission = { status: 'granted', accessPrivileges: 'all' };
  const pages = vi.fn(async ({ first, after = '0' }) => {
    const end = Number(after) + first;
    return { assets: rows.slice(Number(after), end), endCursor: String(end), hasNextPage: end < rows.length };
  });
  let token = 'first';
  let assets = [];
  const versions = new Map();
  const observed = (row) => ({
    ...row,
    size: bytesByUri.get(row.uri)?.length,
    changeVersion: versions.get(row.id) ?? 'primary:volume:1:1',
  });
  cameraRollMembers.mockImplementation(async (ids) => rows.filter((row) => ids.includes(row.id)).map(observed));
  const libraryChanges = vi.fn(async (previous) => ({
    token,
    count: rows.length,
    assets: !previous ? undefined : previous === token ? [] : assets.map(observed),
  }));
  stubNativeModule('expo', {
    requireOptionalNativeModule: () => ({ libraryChanges, cameraRollMembers }),
    requireNativeModule: () => ({ hash: nativeHash }),
  });
  stubNativeModule('expo-media-library/legacy', {
    MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
    SortBy: { creationTime: 'creationTime', modificationTime: 'modificationTime' },
    getPermissionsAsync: async () => permission,
    getAlbumAsync: async () => ({ id: 'camera' }),
    getAssetsAsync: pages,
  });
  readInfo.mockReturnValue(42);
  const checkDeviceMedia = vi.fn(async ({ assets }) => response(assets));
  const uploadBatch = vi.fn();
  const onScopeComplete = vi.fn();
  const run = (options = {}) =>
    runDeviceMediaSync({
      client: { gallery: { checkDeviceMedia } },
      installationId: target.installationId,
      profile: createDefaultSyncProfile(target),
      runId: 'phone',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch,
      onScopeComplete,
      ...options,
    });
  return {
    run,
    permission,
    pages,
    libraryChanges,
    uploadBatch,
    onScopeComplete,
    checkDeviceMedia,
    change: (...changes) => {
      token += 'x';
      for (const row of changes) versions.set(row.id, token);
      assets = changes;
    },
  };
}

function providerRow(filename, bytes = filename, albumId = 'camera') {
  const uri = 'file:///storage/emulated/0/DCIM/Camera/' + filename;
  bytesByUri.set(uri, Buffer.from(bytes));
  return {
    id: filename,
    filename,
    uri,
    albumId,
    creationTime: 42,
    modificationTime: 42,
    mediaType: /\.mov$/i.test(filename) ? 'video' : /\.(xmp|abc)$/i.test(filename) ? 'unknown' : 'photo',
  };
}

it('measures a 40-photo page with 18 visible before backup, on reopen and after two same-size edits', async () => {
  galleryFixture(0);
  const rows = Array.from({ length: 40 }, (_, i) => providerRow('image' + i + '.jpg', Buffer.alloc(1024, i)));
  const { run, change, checkDeviceMedia, uploadBatch, libraryChanges } = phoneLibrary(rows);
  const measure = async () => {
    vi.clearAllMocks();
    const { items } = await library.listDeviceMediaPage({ scope: 'camera-roll', limit: 40 });
    const pairs = await restoreGalleryPairs(target, items, () => true);
    const session = gallerySession({ check: checkDeviceMedia });
    session.update(items.slice(0, 18));
    await vi.advanceTimersByTimeAsync(150);
    expect(items.slice(0, 18).every((item) => session.badge(item) === 'on-server')).toBe(true);
    session.update([]);
    const galleryChecks = checkDeviceMedia.mock.calls.length;
    expect((await run()).summary.deduplicated).toBe(40);
    expect(uploadBatch).not.toHaveBeenCalled();
    expect(readInfo).not.toHaveBeenCalled();
    expect(libraryChanges).toHaveBeenCalledTimes(2);
    return {
      restored: Object.keys(pairs).length,
      metadataBatches: cameraRollMembers.mock.calls.length,
      bytes: readBytes.mock.calls.reduce((sum, [length]) => sum + length, 0),
      galleryChecks,
      backupChecks: checkDeviceMedia.mock.calls.length - galleryChecks,
      checkedItems: checkDeviceMedia.mock.calls.flatMap(([dto]) => dto.assets).length,
    };
  };
  expect(await measure()).toEqual({
    restored: 0,
    metadataBatches: 2,
    bytes: 40960,
    galleryChecks: 5,
    backupChecks: 4,
    checkedItems: 40,
  });
  expect(await measure()).toEqual({
    restored: 40,
    metadataBatches: 1,
    bytes: 0,
    galleryChecks: 0,
    backupChecks: 0,
    checkedItems: 0,
  });
  for (const i of [1, 39]) bytesByUri.set(rows[i].uri, Buffer.alloc(1024, 99));
  change(rows[1], rows[39]);
  expect(await measure()).toEqual({
    restored: 38,
    metadataBatches: 1,
    bytes: 2048,
    galleryChecks: 1,
    backupChecks: 1,
    checkedItems: 2,
  });
});

it('hands a fresh local-only Gallery digest to backup without another read or check', async () => {
  galleryFixture(0);
  const { run, checkDeviceMedia, uploadBatch } = phoneLibrary([providerRow('waiting.jpg', 'new')]);
  checkDeviceMedia.mockImplementation(async ({ assets }) => response(assets, 'local-only'));
  const { items } = await library.listDeviceMediaPage({ scope: 'camera-roll' });
  const session = gallerySession({ check: checkDeviceMedia });
  session.update(items);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.updates[items[0].id].status).toBe('local-only');
  session.update([]);
  vi.clearAllMocks();
  uploadBatch.mockImplementation(async ([item], _, prepared) => {
    expect(prepared.get(item.id).componentResults[0].result).toMatchObject({
      status: 'cached',
      sha256: createHash('sha256').update('new').digest('hex'),
    });
    return [{ item, status: 'uploaded', result: 'uploaded', mediaId: 'new' }];
  });
  expect((await run()).summary.uploaded).toBe(1);
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
});

it('requires a new digest after a volume reset, uncertain evidence or limited access', async () => {
  const rows = [providerRow('reset.jpg', 'old')];
  const { run, permission, checkDeviceMedia } = phoneLibrary(rows);
  discoveryHistory(async () => undefined);
  await run();
  await run();
  expect(nativeHash).toHaveBeenCalledOnce();
  bytesByUri.set(rows[0].uri, Buffer.from('new'));
  const read = (changeVersion) => cameraRollMembers.mockResolvedValueOnce([{ ...rows[0], size: 3, changeVersion }]);
  read('primary:rebuilt:1:1');
  await run();
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components[0].sha256).toBe(
    createHash('sha256').update('new').digest('hex')
  );
  read(undefined);
  await run();
  read(undefined);
  await run();
  permission.accessPrivileges = 'limited';
  await run();
  expect(nativeHash).toHaveBeenCalledTimes(5);
  expect(checkDeviceMedia).toHaveBeenCalledTimes(5);
});

it('restores a full PhotoKit Live Photo from batch evidence and rechecks both resources on a history gap', async () => {
  platform.OS = 'ios';
  const item = withCompanion('live-photo-video', 'one:live-photo-video');
  const [main, video] = item.components;
  bytesByUri.set(main.uri, Buffer.from('abc'));
  bytesByUri.set(video.uri, Buffer.from('film'));
  let version = 'photo-history-1';
  const row = {
    id: 'one',
    mediaType: 'photo',
    uri: 'ph://one',
    filename: 'one.jpg',
    modificationTime: 42,
    mediaSubtypes: ['livePhoto'],
  };
  const getAssets = async () => ({
    assets: [{ ...row, size: 3, pairedSize: 4, changeVersion: version }],
    hasNextPage: false,
  });
  const getAssetInfoAsync = vi.fn(async (id) =>
    id === 'one'
      ? { ...row, localUri: main.uri, pairedVideoAsset: { id: 'temporary', uri: video.uri, filename: 'one.mov' } }
      : { id, localUri: video.uri, filename: 'one.mov' }
  );
  stubNativeModule('expo', { requireNativeModule: () => ({ getAssets, hash: nativeHash }) });
  stubNativeModule('expo-media-library/legacy', {
    MediaType: {},
    SortBy: {},
    getAssetInfoAsync,
    getPermissionsAsync: async () => ({ status: 'granted', accessPrivileges: 'all' }),
  });
  const page = async () => (await library.listDeviceMediaPage({ scope: 'camera-roll' })).items;
  const digest = async () => (await library.hashDeviceMediaItems(await page(), { fromListing: true }))[0];
  const cold = await digest();
  expect(cold.complete).toBe(true);
  await cacheVerified([{ item: cold.item, mediaId: 'remote' }]);
  vi.clearAllMocks();
  const lightweight = await page();
  expect((await loadStatus(lightweight[0])).size).toBe(1);
  expect(Object.keys(await restoreGalleryPairs(target, lightweight, () => true))).toEqual([cold.item.id]);
  expect((await digest()).componentResults.map(({ result }) => result.status)).toEqual(['cached', 'cached']);
  expect(getAssetInfoAsync).not.toHaveBeenCalled();
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
  version = 'new-baseline';
  bytesByUri.set(video.uri, Buffer.from('edit'));
  expect(await restoreGalleryPairs(target, await page(), () => true)).toEqual({});
  expect((await digest()).componentResults.map(({ result }) => result.status)).toEqual(['hashed', 'hashed']);
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('verifies a non-adjacent manifest once across Gallery, manual upload, resumed backup and unchanged discovery', async () => {
  const rows = Array.from({ length: 205 }, (_, i) => providerRow('image' + i + '.jpg'));
  for (const { position, filename, bytes } of phoneCompanions) rows[position - 1] = providerRow(filename, bytes);
  const { run, pages, checkDeviceMedia } = phoneLibrary(rows);
  const manifest = phoneCompanions.map(({ filename, role, bytes }) => ({
    role,
    filename,
    size: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }));
  const gallery = [];
  let page;
  do {
    page = await library.listDeviceMediaPage({
      scope: 'camera-roll',
      limit: 40,
      cursor: page?.nextCursor,
      companions: page?.companions,
    });
    gallery.push(...page.items);
  } while (page.nextCursor);
  const [main] = manifest;
  expect(gallery).toHaveLength(202);
  const item = gallery.find((i) => i.filename === main.filename);
  const hash = await library.hashDeviceMediaItem(item);
  const manual = buildDeviceMediaUploadRequest(hash, { clientUploadId: 'manual', installationId: 'phone' });
  expect(manual.components).toHaveLength(manifest.length);
  for (const part of manifest) expect(manual.components).toContainEqual(expect.objectContaining(part));
  let live = true;
  expect(
    (
      await run({
        shouldContinue: () => live,
        onStatusesUpdated: () => {
          live = false;
        },
      })
    ).completed
  ).toBe(false);
  expect(db.prepare('SELECT * FROM sync_discovery').get()).toBeUndefined();
  expect((await run()).summary).toMatchObject({ deduplicated: 202, attention: 0 });
  const checked = checkDeviceMedia.mock.calls
    .flatMap(([dto]) => dto.assets)
    .filter((asset) => asset.assetId === main.filename);
  expect(checked).toEqual([
    {
      assetId: main.filename,
      sourceId: 'camera',
      components: manual.components.map(({ role, sha256 }) => ({ role, sha256 })),
    },
  ]);
  expect(db.prepare('SELECT token FROM sync_discovery').get().token).toBe('first');
  pages.mockClear();
  checkDeviceMedia.mockClear();
  expect((await run()).summary).toMatchObject({ deduplicated: 202, attention: 0 });
  expect(pages).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
});

it('reopens the original for late RAW and compound sidecars, then rehashes a same-size companion edit', async () => {
  const rows = [providerRow('late.jpg')];
  const { run, change, checkDeviceMedia } = phoneLibrary(rows);
  await run();
  for (const filename of ['late.DNG', 'late.jpg.xmp']) {
    const row = providerRow(filename);
    rows.push(row);
    change(row);
    expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
    expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toHaveLength(rows.length);
  }
  const edit = rows[2];
  const bytes = Buffer.from('EDIT.jpg.xmp');
  bytesByUri.set(edit.uri, bytes);
  change(edit);
  expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
  expect(checkDeviceMedia.mock.calls).toHaveLength(4);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toContainEqual({
    role: 'sidecar:xmp',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  expect(readBytes).toHaveBeenCalledTimes(4);
  bytesByUri.set(rows[0].uri, Buffer.from('EDIT.jpg'));
  bytesByUri.set(rows[1].uri, Buffer.from('EDIT.DNG'));
  change(rows[0], rows[1]);
  expect((await run()).summary).toMatchObject({ deduplicated: 1, attention: 0 });
  expect(readBytes).toHaveBeenCalledTimes(6);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components).toHaveLength(3);
});

it('backs up standalone RAW, calls out missing and unsupported files and retries them after limited access', async () => {
  const rows = [
    providerRow('solo.dng'),
    providerRow('orphan.jpg.xmp'),
    providerRow('bad.abc'),
    providerRow('img.jpg'),
    providerRow('img.xmp'),
  ];
  bytesByUri.delete(rows[4].uri);
  const { run, permission, checkDeviceMedia, onScopeComplete, uploadBatch } = phoneLibrary(rows);
  permission.accessPrivileges = 'limited';
  expect((await run()).summary).toMatchObject({ deduplicated: 1, unsupported: 2, unavailable: 1, incompleteScopes: 1 });
  expect(checkDeviceMedia.mock.calls[0][0].assets).toMatchObject([
    { assetId: 'solo.dng', components: [{ role: 'main' }] },
  ]);
  permission.accessPrivileges = 'all';
  expect((await run()).summary).toMatchObject({ deduplicated: 1, unsupported: 2, unavailable: 1, attention: 3 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('attention');
  expect(db.prepare('SELECT * FROM sync_discovery').get()).toBeUndefined();
  rows.push(providerRow('orphan.jpg'), providerRow('bad.jpg'));
  providerRow('img.xmp');
  expect((await run()).summary).toMatchObject({ deduplicated: 4, attention: 0 });
  expect(onScopeComplete.mock.lastCall[2].health).toBe('healthy');
  expect(uploadBatch).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('matches a full scan after changes, a gap and interrupted %s discovery', async (os) => {
  platform.OS = os;
  const asset = (id) => {
    const item = photo({ id });
    item.platform = item.components[0].platform = os;
    item.id = 'media:' + os + ':' + id;
    item.components[0].identity = os + ':' + id;
    return item;
  };
  const items = [asset('one'), asset('two')];
  const { run, page } = scopedRunner(items);
  const profile = createDefaultSyncProfile(target);
  let token = '1';
  let changes = [];
  const history = discoveryHistory(async (previous) => ({
    token,
    count: os === 'android' ? items.length : undefined,
    permission: fullPermission,
    items: previous ? (previous === token ? [] : changes) : undefined,
    changedIds: previous === token ? [] : changes.map((item) => item.platformAssetId),
  }));
  const checks = [];
  const queue = [];
  const uploaded = new Set();
  const checkDeviceMedia = async ({ assets }) => {
    checks.push(...assets.map((asset) => asset.assetId));
    return {
      results: assets.map(
        (asset) => response([asset], uploaded.has(asset.components[0].sha256) ? 'on-server' : 'local-only').results[0]
      ),
    };
  };
  let active = true;
  const uploadBatch = async (batch, _, hashes) => {
    queue.push(...batch.map((item) => item.platformAssetId));
    for (const item of batch) uploaded.add(hashes.get(item.id).componentResults[0].result.sha256);
    await cacheVerified(batch.map((item) => ({ item, mediaId: 'media' })));
    if (token === '2') active = false;
    return batch.map((item) => ({ item, status: 'uploaded', result: 'uploaded', mediaId: 'media' }));
  };
  const pass = async (id) =>
    run({
      client: { gallery: { checkDeviceMedia } },
      uploadBatch,
      shouldContinue: () => active,
      runId: id,
      progress: await openSyncProgress(profile, target.installationId, id),
    });
  const snapshot = () => db.prepare('SELECT assetId, version, status, mediaId FROM statuses ORDER BY assetId').all();
  const checkpoint = () => db.prepare('SELECT token FROM sync_discovery').get()?.token;
  readInfo.mockReturnValue(42);
  items.forEach((item, i) => bytesByUri.set(item.uri, new Uint8Array([0, 0, i])));
  expect((await pass('seed')).summary.uploaded).toBe(2);
  expect(checkpoint()).toBe('1');
  expect((await pass('warm')).summary.deduplicated).toBe(2);
  expect(page).toHaveBeenCalledTimes(1);
  // A backdated insert tied on modification time. Lose the runtime after commit.
  token = '2';
  const added = asset('older');
  added.creationTime = 0;
  items.push(added);
  bytesByUri.set(added.uri, new Uint8Array([0, 0, 2]));
  changes = [added];
  expect((await pass('resume')).completed).toBe(false);
  expect(checkpoint()).toBe('1');
  active = true;
  expect((await pass('resume')).summary.deduplicated).toBe(3);
  expect(checkpoint()).toBe('2');
  expect(page).toHaveBeenCalledTimes(1);
  // The provider reports a byte edit that preserved both size and timestamp.
  token = '3';
  items[0].components[0].changeVersion = 'same-size-edit';
  bytesByUri.set(items[0].uri, new Uint8Array([0, 0, 3]));
  changes = [items[0]];
  expect((await pass('edit')).summary.uploaded).toBe(1);
  expect(queue).toEqual(['one', 'two', 'older', 'one']);
  expect(checks).toEqual(queue);
  expect(page).toHaveBeenCalledTimes(1);
  token = '4';
  items.splice(1, 1);
  changes = [];
  if (os === 'ios')
    history.mockReturnValueOnce(async (previous) => ({
      token,
      permission: fullPermission,
      items: [],
      changedIds: previous === token ? [] : ['two'],
    }));
  expect((await pass('move')).summary.deduplicated).toBe(2);
  expect(page).toHaveBeenCalledTimes(2);
  const before = snapshot();
  expect(before).toHaveLength(3);
  history.mockReturnValue(async () => undefined);
  expect((await pass('gap')).summary.deduplicated).toBe(2);
  expect(checkpoint()).toBeUndefined();
  expect(page).toHaveBeenCalledTimes(3);
  expect(snapshot()).toEqual(before);
  expect(queue).toHaveLength(4);
});

it('replays a late stale batch without double counting, and isolates account and limited coverage', async () => {
  const items = Array.from({ length: 205 }, (_, id) => photo({ id: String(id) }));
  const { run, page, checkDeviceMedia } = scopedRunner([]);
  page.mockImplementation(async (options) => libraryPage(items, options));
  const history = discoveryHistory(async (previous) => ({
    token: 'saved',
    permission: fullPermission,
    count: items.length,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  await saveDeviceMediaStatusCache(
    target,
    items.map((item, i) => ({
      item,
      status: i === 0 ? 'in-server-trash' : i === 1 ? 'deleted-on-server' : 'on-server',
      mediaId: String(i),
    }))
  );
  const uploadBatch = vi.fn();
  const expected = { deduplicated: 203, excluded: 2, uploaded: 0 };
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect(page).toHaveBeenCalledTimes(3);
  await invalidateDeviceMediaMatches('server', 'account', ['204']);
  bytesByUri.set(items[204].uri, new Uint8Array(3));
  readInfo.mockReturnValue(42);
  expect((await run({ uploadBatch })).summary).toMatchObject(expected);
  expect(page).toHaveBeenCalledTimes(6);
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(uploadBatch).not.toHaveBeenCalled();
  page.mockResolvedValueOnce({ items: [], permission: { granted: true, accessPrivileges: 'limited' }, hasMore: false });
  const other = createDefaultSyncProfile({ ...target, accountId: 'other', personalShelfId: 'shelf' });
  expect((await run({ profile: other })).summary.incompleteScopes).toBe(1);
  expect(page).toHaveBeenCalledTimes(7);
  expect(db.prepare('SELECT count(*) AS n FROM sync_discovery').get().n).toBe(1);
  history.mockReturnValueOnce(async () => undefined);
  page.mockResolvedValueOnce({ items: [], permission: { granted: true, accessPrivileges: 'limited' }, hasMore: false });
  expect((await run()).summary.incompleteScopes).toBe(1);
  expect(db.prepare('SELECT count(*) AS n FROM sync_discovery').get().n).toBe(0);
  expect(db.prepare('SELECT count(*) AS n FROM statuses').get().n).toBe(205);
});

it('regroups a changed companion and checks the full manifest while reusing the original hash', async () => {
  const live = withCompanion('live-photo-video', 'one:live-photo-video');
  const { run, page, checkDeviceMedia } = scopedRunner([live]);
  for (const part of live.components) bytesByUri.set(part.uri, new Uint8Array(part.size));
  readInfo.mockReturnValue(42);
  let token = 'first';
  discoveryHistory(async (previous) => ({
    token,
    permission: fullPermission,
    items: previous === token ? [] : [live],
    changedIds: previous === token ? [] : ['one'],
  }));
  await run();
  await run();
  expect(page).toHaveBeenCalledOnce();
  token = 'second';
  live.components[1].modificationTime = 43;
  await run();
  expect(page).toHaveBeenCalledTimes(2);
  expect(readBytes.mock.calls).toEqual([[3], [4], [4]]);
  expect(checkDeviceMedia.mock.lastCall[0].assets[0].components.map((part) => part.role)).toEqual([
    'main',
    'paired-video',
  ]);
});

it('keeps mapped membership live across overlap, expiry, server invalidation and an unreliable scan', async () => {
  const item = photo();
  const mapping = albumMapping('album');
  const { run, page, checkDeviceMedia } = scopedRunner([item], [mapping]);
  let present = true;
  const syncMembership = vi.fn(async (_, { photoIds }) => ({ available: true, photoIds: present ? photoIds : [] }));
  const addPhotos = vi.fn();
  const pass = () => run({ client: { gallery: { checkDeviceMedia }, album: { syncMembership, addPhotos } } });
  const read = async (previous) => ({
    token: 'stable',
    permission: fullPermission,
    count: 1,
    items: previous ? [] : undefined,
    changedIds: [],
  });
  const history = discoveryHistory(read);
  bytesByUri.set(item.uri, new Uint8Array(3));
  readInfo.mockReturnValue(42);
  expect((await pass()).summary.deduplicated).toBe(1);
  present = false;
  expect((await pass()).summary).toMatchObject({ deduplicated: 1, missingPlacements: 1 });
  expect(page).toHaveBeenCalledTimes(2);
  expect(syncMembership).toHaveBeenCalledTimes(2);
  expect(checkDeviceMedia).toHaveBeenCalledTimes(1);
  await invalidateDeviceMediaMatches(target.serverId, target.accountId, ['media']);
  await pass();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(2);
  db.prepare('UPDATE statuses SET lastVerifiedAt = ?').run(Date.now() - DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS);
  await pass();
  expect(checkDeviceMedia).toHaveBeenCalledTimes(3);
  expect(nativeHash).toHaveBeenCalledTimes(1);
  expect(addPhotos).not.toHaveBeenCalled();
  history.mockReturnValueOnce(async (previous) =>
    previous === 'stable'
      ? { ...(await read(null)), token: 'gap' }
      : { ...(await read(previous)), token: 'later', changedIds: ['new'] }
  );
  expect((await pass()).summary.incompleteScopes).toBe(1);
  expect(db.prepare('SELECT DISTINCT token FROM sync_discovery').all()).toEqual([{ token: 'stable' }]);
});
