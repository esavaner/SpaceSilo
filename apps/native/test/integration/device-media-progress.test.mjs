import {
  bytesByUri,
  cacheVerified,
  contentSize,
  galleryFixture,
  nativeHash,
  readBytes,
  readInfo,
  readsOf,
  runAsync,
  storedStatuses,
  target,
} from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { libraryPage, scopedRunner } from '../fixtures/device-media-sync.mjs';
import { startDeviceMediaBaseline } from '@/lib/device-media-baseline';
import * as library from '@/lib/device-media-library';
import { openSyncProgress } from '@/lib/device-media-sync-progress';
import { saveDeviceMediaStatusCache } from '@/utils/device-media-status-cache';
import { createDefaultSyncProfile } from '@/utils/device-media-sync-state';

it('restores per-version counts across handoff and retries without using them as verification evidence', async () => {
  const profile = createDefaultSyncProfile(target);
  const open = () => openSyncProgress(profile, target.installationId, 'run');
  const items = Array.from({ length: 7 }, (_, id) => photo({ id: String(id) }));
  const tracker = await open();
  await tracker.record(items.map((item) => ({ item, status: 'queued' })));
  await tracker.record([
    { item: items[0], status: 'uploaded', result: 'uploaded', collisionAction: 'rename' },
    { item: items[1], status: 'failed' },
    { item: items[2], status: 'skipped', result: 'excluded' },
    { item: items[3], status: 'canceled' },
    { item: items[4], status: 'uncertain' },
    { item: items[5], status: 'uploaded', result: 'deduplicated' },
    { item: items[6], status: 'suspended' },
  ]);
  const restored = await open();
  expect(restored.summary).toEqual(tracker.summary);
  expect(restored.summary).toMatchObject({
    uploaded: 1,
    collisionsKept: 1,
    failed: 1,
    excluded: 1,
    canceled: 1,
    uncertain: 1,
    deduplicated: 1,
    pending: 1,
  });
  await restored.record([
    { item: items[0], status: 'uploaded', result: 'deduplicated' },
    { item: items[0], status: 'uploaded', result: 'uploaded' },
    { item: items[1], status: 'uploaded', result: 'uploaded' },
    { item: items[6], status: 'uploaded', result: 'uploaded' },
    { item: photo({ id: '0', modificationTime: 43 }), status: 'uploaded', result: 'deduplicated' },
  ]);
  await restored.scope('album', true, [{ item: items[0], placement: 'not-in-target-album' }]);
  expect((await open()).summary).toMatchObject({
    uploaded: 3,
    collisionsKept: 1,
    deduplicated: 2,
    pending: 0,
    failed: 0,
    missingPlacements: 1,
  });
  expect((await storedStatuses(['0'])).size).toBe(0);
  const other = await openSyncProgress({ ...profile, accountId: 'other' }, target.installationId, 'run');
  expect(other.summary.uploaded).toBe(0);
});

it('records first digest and upload progress once and sums hash durations in an independent snapshot', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', undefined);
  expect(startDeviceMediaBaseline()).toBeUndefined();
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  using clock = vi.spyOn(performance, 'now').mockReturnValue(10);
  const baseline = startDeviceMediaBaseline();
  baseline.progress(0);
  clock.mockReturnValue(15);
  baseline.digest(11);
  clock.mockReturnValue(20);
  baseline.digest(17);
  clock.mockReturnValue(24);
  baseline.progress(1);
  clock.mockReturnValue(40);
  baseline.progress(100);
  const snapshot = baseline.finish();
  baseline.inspect(1);
  expect(snapshot).toStrictEqual({
    inspected: 0,
    bytesHashed: 0,
    firstDigestMs: 5,
    hashMs: 7,
    firstProgressMs: 14,
    elapsedMs: 30,
  });
});

async function warmScan() {
  const items = galleryFixture(205);
  await cacheVerified(items.map((item) => ({ item, mediaId: item.platformAssetId })));
  const lightweight = items.map((item) =>
    photo({ id: item.platformAssetId, uri: 'content://' + item.platformAssetId, size: null })
  );
  const { run, page, checkDeviceMedia } = scopedRunner([]);
  page.mockImplementation(async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return libraryPage(lightweight, options);
  });
  const uploadBatch = vi.fn();
  const open = (publish, runId = 'run') =>
    openSyncProgress(createDefaultSyncProfile(target), target.installationId, runId, publish);
  const writes = () => runAsync.mock.calls.filter(([sql]) => sql.includes('INSERT OR REPLACE INTO sync_outcomes'));
  return {
    run: (options) => run({ uploadBatch, ...options }),
    open,
    writes,
    checkDeviceMedia,
    uploadBatch,
    items,
    lightweight,
  };
}

it.each(['slow', 'fast'])('publishes bounded warm counts across pages with %s version checks', async (speed) => {
  const { run, open, writes, checkDeviceMedia, uploadBatch } = await warmScan();
  contentSize.mockImplementation(async (uri) => {
    const index = Number(uri.slice('content://'.length)) % 100;
    if (speed === 'slow') await new Promise((resolve) => setTimeout(resolve, (index + 1) * 10));
    return 3;
  });
  const updates = [];
  const start = Date.now();
  const progress = await open(({ summary }) => {
    if (summary.deduplicated !== (updates.at(-1)?.count ?? 0)) {
      updates.push({ count: summary.deduplicated, ms: Date.now() - start });
    }
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result).toMatchObject({ completed: true, summary: { deduplicated: 205, uploaded: 0, attention: 0 } });
  expect((await open()).summary).toEqual(result.summary);
  expect(readsOf('statuses')).toHaveLength(3);
  expect(contentSize).toHaveBeenCalledTimes(205);
  expect(nativeHash).not.toHaveBeenCalled();
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(uploadBatch).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(updates.length);
  expect(updates.length).toBeLessThan(15);
  expect(updates.map(({ count }) => count)).toEqual(expect.arrayContaining([100, 200, 205]));
  for (const [index, update] of updates.entries()) {
    const previous = updates[index - 1] ?? { count: 0, ms: 0 };
    expect(update.count - previous.count).toBeLessThanOrEqual(25);
    expect(update.ms - previous.ms).toBeLessThanOrEqual(250);
  }
});

it('publishes progress before inspecting every local file on a warm page', async () => {
  const { run, open, lightweight, items } = await warmScan();
  for (const [index, item] of lightweight.entries()) item.components[0].uri = items[index].uri;
  const inspections = [];
  const progress = await open(({ summary }) => {
    if (summary.deduplicated) inspections.push(readInfo.mock.calls.length);
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  expect((await pending).summary.deduplicated).toBe(205);
  expect(inspections[0]).toBeLessThan(100);
  expect(readInfo).toHaveBeenCalledTimes(205);
});

it('resumes a paused warm page from durable versions without counting late matches or repeating writes', async () => {
  const { run, open, writes, checkDeviceMedia, uploadBatch } = await warmScan();
  const blocked = Promise.withResolvers();
  contentSize.mockImplementation(async (uri) => (Number(uri.slice('content://'.length)) < 87 ? blocked.promise : 3));
  const controller = new AbortController();
  const progress = await open();
  const pending = run({ progress, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(250);
  expect(progress.summary.deduplicated).toBe(13);
  controller.abort();
  blocked.resolve(3);
  await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ completed: false, waiting: true, summary: { deduplicated: 13 } });
  const restored = await open();
  expect(restored.summary).toEqual(progress.summary);
  const resumed = run({ progress: restored });
  await vi.runAllTimersAsync();
  expect(await resumed).toMatchObject({ completed: true, summary: { deduplicated: 205, attention: 0 } });
  const written = writes().length;
  const repeat = run({ progress: await open() });
  await vi.runAllTimersAsync();
  expect((await repeat).summary).toEqual(restored.summary);
  expect(writes()).toHaveLength(written);
  const fresh = run({ progress: await open(undefined, 'next') });
  await vi.runAllTimersAsync();
  expect((await fresh).summary).toEqual(restored.summary);
  expect(writes().length).toBeGreaterThan(written);
  expect(checkDeviceMedia).not.toHaveBeenCalled();
  expect(uploadBatch).not.toHaveBeenCalled();
  expect(nativeHash).not.toHaveBeenCalled();
});

it('keeps mixed warm page counts separate from exclusions, changed versions and queued transfers', async () => {
  const { run, open, checkDeviceMedia, uploadBatch, items, lightweight } = await warmScan();
  await saveDeviceMediaStatusCache(target, [
    { item: items[0], status: 'in-server-trash' },
    { item: items[1], status: 'local-only' },
    { item: items[2], status: 'partially-backed-up' },
    { item: items[200], status: 'deleted-on-server' },
  ]);
  lightweight[1] = items[1];
  lightweight[2] = items[2];
  await library.hashDeviceMediaItems([items[1], items[2]]);
  readBytes.mockClear();
  lightweight[100] = photo({ id: '100', size: 4 });
  bytesByUri.set(items[100].uri, new Uint8Array(4));
  contentSize.mockResolvedValue(3);
  const progress = await open();
  uploadBatch.mockImplementation(async (batch) => {
    expect(progress.summary).toMatchObject({ deduplicated: 97, pending: 2, excluded: 1 });
    return batch.map((item, index) => ({ item, status: index ? 'failed' : 'uploaded' }));
  });
  const pending = run({ progress });
  await vi.runAllTimersAsync();
  expect((await pending).summary).toMatchObject({
    deduplicated: 201,
    uploaded: 1,
    failed: 1,
    excluded: 2,
    pending: 0,
    uncertain: 0,
    attention: 3,
  });
  expect((await open()).summary).toEqual(progress.summary);
  expect(uploadBatch).toHaveBeenCalledOnce();
  expect(readBytes).toHaveBeenCalledExactlyOnceWith(4);
  expect(checkDeviceMedia).toHaveBeenCalledOnce();
  expect(checkDeviceMedia.mock.calls[0][0].assets.map(({ assetId }) => assetId)).toEqual(['100']);
});

it('counts only newly confirmed bytes across fresh and partial starts, retries and duplicate replies', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const chunk = 4 * 1024 * 1024;
  const size = 82_801_209;
  for (const initial of [0, chunk]) {
    const probe = startDeviceMediaBaseline();
    const observe = (offset) => probe.observeOffset('video', offset, size);
    for (let offset = initial; offset <= 3 * chunk; offset += chunk) observe(offset);
    observe(3 * chunk);
    observe(2 * chunk);
    expect(probe.windows()).toMatchObject([{ bytes: 3 * chunk - initial }]);
    // Reconnect confirms the fourth chunk before transfer continues.
    observe(4 * chunk);
    observe(4 * chunk);
    expect(probe.windows()).toMatchObject([{ bytes: 4 * chunk - initial }]);
    observe(size);
    observe(size);
    expect(probe.windows()).toMatchObject([{ bytes: size - initial }]);
  }
});

it('splits local counters at five and thirty minutes, including waits across an interval', () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  using clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const probe = startDeviceMediaBaseline();
  probe.committed(false);
  probe.observeOffset('main', 0, 100);
  probe.observeOffset('main', 30, 100);
  clock.mockReturnValue(299900);
  const checked = probe.time('check');
  clock.mockReturnValue(300025);
  checked();
  probe.committed(true);
  probe.observeOffset('main', 100, 100);
  probe.pause();
  clock.mockReturnValue(1800025);
  probe.resume();
  const transfer = probe.time('chunk');
  clock.mockReturnValue(1810125);
  probe.pause('osWaiting', 10000);
  transfer();
  probe.resume();
  expect(probe.windows()).toMatchObject([
    { minute: 0, items: 1, videos: 0, bytes: 30, check: 100, waiting: 0 },
    { minute: 5, items: 1, videos: 1, bytes: 70, check: 25, waiting: 1499975 },
    { minute: 30, items: 0, bytes: 0, retries: 2, waiting: 25, osWaiting: 10000, chunk: 100 },
  ]);
});
