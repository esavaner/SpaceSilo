import { bytesByUri, cacheVerified, stopExecution, storedStatuses, target } from '../fixtures/device-media-ledger.mjs';
import { describe, expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { interruptedRun, mountInterruptedRun, runtimeKey } from '../fixtures/device-media-sync-runtime.mjs';
import {
  albumMapping,
  discoveryHistory,
  fullPermission,
  placementWrites,
  response,
  uploadSession,
} from '../fixtures/device-media-sync.mjs';
import { readDeviceMediaUploadQueue, writeDeviceMediaUploadQueue } from '@/lib/device-media-store';
import { syncCreationKey, syncUploadId } from '@/lib/device-media-sync-policy';
import { transferDeviceMediaItem } from '@/lib/device-media-sync-runner';
import {
  getDeviceMediaStatusVersion,
  placementKey,
  saveDeviceMediaStatusCache,
} from '@/utils/device-media-status-cache';

it('pauses an interrupted phone backup on reconnect until recovery settings are reviewed', async () => {
  const { task, profile, gallery, reconnect, files, key } = await interruptedRun();
  reconnect.mockImplementation(async function () {
    this.account.syncReviewId = 'restored';
    return true;
  });
  await task();
  expect(gallery.checkDeviceMedia).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  expect(profile()).toMatchObject({ enabled: false, activeRunId: null });
  expect(JSON.parse(files.get(runtimeKey)).error).toBe('sync.recoveryReview');
  files.set(key, JSON.stringify({ ...profile(), enabled: true, pendingRequested: true, syncReviewId: 'restored' }));
  await task();
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0].syncReviewId).toBe('restored');
});

it.each(['start', 'check', 'cache'])('recovers a committed upload from %s before its progress write', async (path) => {
  const { item: lost, prior, task, gallery, profile, files, key } = await interruptedRun();
  const runId = prior.activeRunId;
  gallery.uploadDeviceMediaChunk.mockResolvedValue({ bytesReceived: 3 });
  let committed;
  gallery.finalizeDeviceMediaUpload.mockImplementationOnce(async (_, { creationKey }) => {
    committed = { outcome: 'committed', mediaId: 'created', receiptId: 'new-receipt', creationKey };
    return committed;
  });
  const transfer = await transferDeviceMediaItem({
    client: { gallery },
    item: lost,
    runId,
    installationId: target.installationId,
    clientUploadId: syncUploadId(runId, prior.revision, 'library', lost),
    automatic: true,
  });
  // Stop before recording the result. Resume from only the profile, SQLite and server responses.
  if (path === 'cache') {
    const { mediaId, receiptId, creationKey } = transfer;
    await cacheVerified([{ item: lost, mediaId, receiptId, creationKey }]);
  } else if (path === 'start') {
    await saveDeviceMediaStatusCache(target, [{ item: lost, status: 'local-only' }]);
    gallery.startDeviceMediaUpload.mockResolvedValueOnce(committed);
  } else {
    gallery.checkDeviceMedia.mockImplementationOnce(async ({ assets }) => ({
      results: [{ ...response(assets).results[0], ...committed }],
    }));
  }
  expect(await task()).toBe(true);
  expect(profile()).toMatchObject({
    lastRunAt: prior.lastRunAt,
    lastResult: { uploaded: 2, deduplicated: 0, collisionsKept: 1, attention: 0, pending: 0 },
  });
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  gallery.checkDeviceMedia.mockClear();
  expect(await task()).toBe(true);
  expect(profile().lastResult).toMatchObject({ uploaded: 0, deduplicated: 2, attention: 0 });
  expect(gallery.checkDeviceMedia).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
});

it.each(['run', 'version'])(
  'counts a cached match from another %s as reused despite a pending attempt',
  async (kind) => {
    const { task, profile, gallery, item, prior } = await interruptedRun();
    const creationKey = syncCreationKey(
      kind === 'run' ? 'earlier' : prior.activeRunId,
      getDeviceMediaStatusVersion(kind === 'version' ? photo({ id: item.platformAssetId, modificationTime: 41 }) : item)
    );
    await cacheVerified([{ item, mediaId: 'earlier-copy', creationKey }]);
    expect(await task()).toBe(true);
    expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0 });
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  }
);

it.each(['start', 'finalize'])('keeps an existing match found at %s reused despite pending work', async (stage) => {
  const { task, profile, gallery } = await interruptedRun();
  const match = {
    outcome: 'committed',
    mediaId: 'other-copy',
    receiptId: 'other-receipt',
    creationKey: stage === 'start' ? 'a'.repeat(64) : null,
  };
  if (stage === 'start') gallery.startDeviceMediaUpload.mockResolvedValueOnce(match);
  else {
    gallery.uploadDeviceMediaChunk.mockResolvedValueOnce({ bytesReceived: 3 });
    gallery.finalizeDeviceMediaUpload.mockResolvedValueOnce(match);
  }
  expect(await task()).toBe(true);
  expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0, collisionsKept: 1 });
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledTimes(stage === 'start' ? 0 : 1);
});

it('honors remote album edits in the scheduled task', async () => {
  const { page, files, key, profile, setup, task, gallery, album } = await interruptedRun();
  gallery.uploadDeviceMediaChunk.mockResolvedValue({ bytesReceived: 3 });
  discoveryHistory(async (previous, album) => ({
    token: 'mapped',
    permission: fullPermission,
    count: album ? 1 : 0,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  const mapped = photo({ id: 'mapped' });
  bytesByUri.set(mapped.uri, new Uint8Array([3, 2, 1]));
  const mapping = albumMapping();
  page.mockImplementation(async ({ scope }) => ({
    items: scope === 'camera-roll' ? [] : [mapped],
    permission: { granted: true },
    hasMore: false,
  }));
  gallery.finalizeDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'mapped-media',
    receiptId: 'mapped-receipt',
    placement: 'placed',
  });
  files.set(key, JSON.stringify({ ...setup, mappings: [mapping] }));
  expect(await task()).toBe(true);
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0].albumId).toBe(mapping.targetAlbumId);
  expect(album.syncMembership.mock.calls.map(([, dto]) => dto.photoIds)).toEqual([[]]);
  expect(placementWrites()).toHaveLength(0);
  expect(profile().mappings[0].status).toBe('healthy');
  page.mockClear();
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  expect(await task()).toBe(true);
  expect(page).not.toHaveBeenCalled();
  expect(profile()).toMatchObject({
    mappings: [{ status: 'attention' }],
    lastResult: { deduplicated: 1, missingPlacements: 1, uploaded: 0 },
  });
  expect(album.syncMembership.mock.lastCall[1].photoIds).toEqual(['mapped-media']);
  expect(album.addPhotos).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
  expect((await storedStatuses(['mapped'])).get('mapped')).toMatchObject({
    status: 'on-server',
    receiptId: 'mapped-receipt',
    placementMappingIds: [placementKey(mapping.id, mapping.targetAlbumId)],
  });

  // Even if a later content check needs a transfer, start must not restore the old link.
  await saveDeviceMediaStatusCache(target, [{ item: mapped, status: 'partially-backed-up' }]);
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'mapped-media',
    receiptId: 'mapped-receipt',
    placement: 'not-requested',
  });
  files.set(key, JSON.stringify({ ...profile(), pendingRequested: true }));
  expect(await task()).toBe(true);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.startDeviceMediaUpload.mock.lastCall[0].albumId).toBeUndefined();
  expect(album.addPhotos).not.toHaveBeenCalled();
  expect(profile().lastResult.missingPlacements).toBe(1);
});

it('stops a scheduled task disabled while reconnecting', async () => {
  const { files, key, setup, reconnect, task, profile } = await interruptedRun();
  files.set(key, JSON.stringify(setup));
  reconnect.mockImplementationOnce(async () => {
    files.set(key, JSON.stringify({ ...setup, enabled: false, pendingRequested: false }));
    return true;
  });
  expect(await task()).toBe(false);
  expect(profile().enabled).toBe(false);
});

it('skips discovery when the run cannot be saved', async () => {
  const { task, profile, writeDocument, page, gallery } = await interruptedRun();
  const original = profile();
  writeDocument.mockReturnValueOnce(false);
  await task();
  expect(profile()).toEqual(original);
  expect(page).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
});

it('cannot overwrite a profile changed during verification', async () => {
  const { task, profile, prior, gallery, files, key } = await interruptedRun();
  const changed = { ...prior, revision: prior.revision + 1, enabled: false, activeRunId: null };
  gallery.checkDeviceMedia.mockImplementationOnce(async ({ assets }) => {
    files.set(key, JSON.stringify(changed));
    return response(assets, 'local-only');
  });
  await task();
  expect(profile()).toEqual(changed);
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
});

// Start both owners from the same interrupted profile and SQLite outcomes.
async function restoredBackup(owner) {
  if (owner === 'headless') {
    const fixture = await interruptedRun();
    return { ...fixture, start: fixture.task, restart: fixture.task };
  }
  const fixture = await mountInterruptedRun();
  fixture.connect();
  return { ...fixture, start: fixture.render, restart: fixture.reopen };
}

describe.each(['foreground', 'headless'])('%s backup', (owner) => {
  it('waits with the durable counts before connecting on disallowed Wi-Fi', async () => {
    const { start, setWifi, files, reconnect, page, prior, profile } = await restoredBackup(owner);
    setWifi(false, false);
    await start();
    expect(reconnect).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    expect(profile().activeRunId).toBe(prior.activeRunId);
    expect(JSON.parse(files.get(runtimeKey))).toMatchObject({
      status: 'waiting',
      startedAt: prior.lastRunAt,
      summary: { uploaded: 1, pending: 1 },
    });
  });

  it('preserves the original start and counts after a missing chunk reply and restart', async () => {
    const { start, restart, profile, prior, gallery, files, item, reconnect } = await restoredBackup(owner);
    gallery.uploadDeviceMediaChunk.mockRejectedValueOnce(new TypeError('lost reply'));
    if (owner === 'headless') {
      expect(await Promise.all([start(), start()])).toEqual([true, true]);
      expect(reconnect).toHaveBeenCalledOnce();
    } else await start();
    expect(JSON.parse(files.get(runtimeKey))).toMatchObject({
      status: 'waiting',
      startedAt: prior.lastRunAt,
      summary: { uploaded: 1, pending: 1 },
    });
    gallery.startDeviceMediaUpload.mockResolvedValueOnce(uploadSession(3));
    await restart();
    expect(profile()).toMatchObject({
      activeRunId: null,
      lastRunAt: prior.lastRunAt,
      lastResult: { uploaded: 2, deduplicated: 0, pending: 0, collisionsKept: 1, attention: 0 },
    });
    const starts = gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId);
    expect(starts).toEqual([expect.any(String), starts[0]]);
    if (owner === 'headless') expect(starts[0]).toBe(syncUploadId(prior.activeRunId, prior.revision, 'library', item));
    expect(gallery.uploadDeviceMediaChunk.mock.calls[0][4].automatic).toBe(true);
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  });

  it.each(['cancel', 'expire'])('respects a native %s during transfer', async (action) => {
    const manual = {
      id: 'manual',
      batchId: 'manual-batch',
      serverId: 'other-server',
      accountId: 'other-account',
      deviceItem: photo({ id: 'manual-photo' }),
      status: 'suspended',
      sessionId: 'manual-session',
    };
    await writeDeviceMediaUploadQueue([manual], []);
    const { start, profile, prior, gallery, files } = await restoredBackup(owner);
    gallery.uploadDeviceMediaChunk.mockImplementationOnce(async () => {
      stopExecution(action === 'cancel');
      return { bytesReceived: 3 };
    });
    await start();
    const canceled = action === 'cancel';
    expect(profile()).toMatchObject({
      activeRunId: canceled ? null : prior.activeRunId,
      lastRunAt: prior.lastRunAt,
      lastResult: null,
    });
    expect(JSON.parse(files.get(runtimeKey))).toMatchObject({
      status: canceled ? 'canceled' : 'interrupted',
      summary: { uploaded: 1, pending: canceled ? 0 : 1, canceled: canceled ? 1 : 0 },
    });
    expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
    expect(await readDeviceMediaUploadQueue()).toContainEqual(expect.objectContaining(manual));
  });
});
