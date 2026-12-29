import { bytesByUri, db, runAsync, target } from '../fixtures/device-media-ledger.mjs';
import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { mountInterruptedRun, runtimeKey } from '../fixtures/device-media-sync-runtime.mjs';
import { discoveryHistory, fullPermission, response, uploadSession } from '../fixtures/device-media-sync.mjs';
import { advance } from '../fixtures/react-root.mjs';
import { readDeviceMediaUploadQueue } from '@/lib/device-media-store';

const require = createRequire(import.meta.url);

it('includes a chunk confirmed only on Wi-Fi return in the same foreground measurement', async () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const { gallery, view, render, setWifi } = await mountInterruptedRun({ fresh: true });
  const delayed = Promise.withResolvers();
  gallery.uploadDeviceMediaChunk.mockReturnValueOnce(delayed.promise);
  await render();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await act(async () => setWifi(false));
  gallery.startDeviceMediaUpload.mockResolvedValueOnce(uploadSession(3));
  setWifi(true);
  await advance(200);
  await act(async () => delayed.resolve({ bytesReceived: 3 }));
  expect(view.state.runtime.status).toBe('complete');
  expect(view.state.baseline.windows).toMatchObject([{ bytes: 3, retries: 1 }]);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it('resumes the mounted Sync queue when Wi-Fi comes back before the server', async () => {
  const { gallery, view, profile, render, setWifi, page, completed, item } = await mountInterruptedRun({ fresh: true });
  const stalled = Promise.withResolvers();
  const unavailable = Promise.withResolvers();
  const finalize = Promise.withResolvers();
  let acknowledgedAt;
  const queueWrites = () => runAsync.mock.calls.filter(([sql]) => sql.includes('INSERT INTO upload_queue')).length;
  let writesAtUpload;
  gallery.uploadDeviceMediaChunk.mockReturnValueOnce(stalled.promise).mockImplementationOnce(async () => {
    acknowledgedAt = Date.now();
    writesAtUpload = queueWrites();
    return { bytesReceived: 3 };
  });
  gallery.finalizeDeviceMediaUpload.mockReturnValueOnce(finalize.promise);
  await render();
  const original = profile();
  expect(view.progress).toContain('pending=1');
  expect(view.progress).toContain('activity.uploading');
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await act(async () => setWifi(false));
  expect(view.status).toBe('sync.status.waiting');
  expect(view.uploads.items[0].status).toBe('suspended');
  expect(gallery.uploadDeviceMediaChunk.mock.calls[0][4].signal.aborted).toBe(true);
  await advance(35000);
  const reconnectedAt = Date.now();
  gallery.startDeviceMediaUpload.mockReturnValueOnce(unavailable.promise);
  setWifi(true);
  setWifi(false);
  setWifi(true);
  await advance(200);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(view.progress).toContain('uploaded=0');
  expect(view.status).toBe('sync.status.retrying');
  await act(async () => unavailable.reject(new TypeError('offline')));
  await advance(999);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  await advance(1);
  expect(acknowledgedAt - reconnectedAt).toBe(1200);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledTimes(2);
  expect(view.uploads.items[0].progress).toBe(100);
  expect(queueWrites()).toBe(writesAtUpload);
  expect(view.status).toBe('sync.status.running');
  expect(view.progress).toContain('uploaded=0');
  expect(profile()).toMatchObject({ activeRunId: original.activeRunId, lastRunAt: original.lastRunAt });
  const scan = Promise.withResolvers();
  page.mockReturnValueOnce(scan.promise);
  await act(async () => finalize.resolve({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' }));
  expect(view.progress).toContain('uploaded=1');
  expect(view.progress).toContain('deduplicated=1');
  expect(view.progress).toContain('activity.scanning');
  await act(async () => scan.resolve({ items: [completed, item], permission: { granted: true }, hasMore: false }));
  await act(async () => stalled.resolve({ bytesReceived: 3 }));
  expect(view.status).toBe('sync.status.complete');
  expect(profile().lastResult).toMatchObject({ uploaded: 1, deduplicated: 1, pending: 0 });
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(3);
  expect(new Set(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).size).toBe(1);
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ status: 'uploaded', receiptId: 'receipt' }]);
});

async function suspendUpload() {
  const fixture = await mountInterruptedRun({ fresh: true });
  fixture.gallery.uploadDeviceMediaChunk.mockReturnValueOnce(new Promise(() => {}));
  await fixture.render();
  await act(async () => fixture.setWifi(false));
  return fixture;
}

it('bounds a stalled start and ignores unrelated connection updates during backoff', async () => {
  const { gallery, setWifi, render, view, connections } = await suspendUpload();
  gallery.startDeviceMediaUpload
    .mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(new TypeError('offline'));
  setWifi(true);
  await advance(30200);
  expect(gallery.startDeviceMediaUpload.mock.calls[1][1].aborted).toBe(true);
  expect(view.status).toBe('sync.status.waiting');
  await advance(1000);
  connections.servers = [...connections.servers];
  await render();
  await advance(1989);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(4);
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(view.status).toBe('sync.status.complete');
});

it('rechecks after Wi-Fi loss during verification only when charging also resumes', async () => {
  const { gallery, setWifi, setCharging, render, view } = await mountInterruptedRun({
    fresh: true,
    chargingOnly: true,
  });
  gallery.checkDeviceMedia.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(view.progress).toContain('activity.checking');
  await act(async () => {
    setWifi(false);
    setCharging(false);
    setWifi(true);
  });
  await advance(2000);
  expect(view.status).toBe('sync.status.waiting');
  expect(gallery.checkDeviceMedia.mock.calls[0][1].aborted).toBe(true);
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  setCharging(true);
  await advance(200);
  expect(view.status).toBe('sync.status.complete');
  expect(gallery.checkDeviceMedia).toHaveBeenCalledTimes(2);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it('samples a missed Wi-Fi return and reconciles a lost finalize reply without repeating the mutation', async () => {
  const { gallery, view, render, setWifi, queryClient } = await mountInterruptedRun({ fresh: true });
  gallery.finalizeDeviceMediaUpload.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ sessionId: 'session' }]);
  await act(async () => setWifi(false));
  await advance(2000);
  expect(view.status).toBe('sync.status.waiting');
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({ outcome: 'committed', mediaId: 'media', receiptId: 'found' });
  setWifi(true, false);
  await advance(28000);
  expect(view.status).toBe('sync.status.complete');
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ status: 'uploaded', receiptId: 'found' }]);
});

it.each(['in-server-trash', 'deleted-on-server'])('honors %s when a suspended item reconnects', async (status) => {
  const { gallery, profile, setWifi, item } = await suspendUpload();
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'blocked',
    errorKey: 'api.deviceMediaBackupAgainRequired',
  });
  gallery.checkDeviceMedia.mockImplementation(async ({ assets }) => response(assets, status));
  setWifi(true);
  await advance(200);
  expect(profile().lastResult).toMatchObject({ excluded: 1, pending: 0, uploaded: 0 });
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledTimes(2);
  expect(gallery.startDeviceMediaUpload.mock.lastCall[0].allowDeletionOverride).toBeFalsy();
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
  expect(bytesByUri.get(item.uri)).toEqual(new Uint8Array([0, 0, 0]));
});

it.each(['cancel', 'disable', 'switch account'])(
  'keeps suspended work stopped on reconnect after %s',
  async (action) => {
    const { gallery, render, view, setWifi, connect } = await suspendUpload();
    if (action === 'cancel') await act(async () => view.state.cancelRun());
    if (action === 'disable') await act(async () => view.state.setEnabled(false));
    if (action !== 'switch account') expect(view.status).toBe('sync.status.canceled');
    if (action === 'switch account') {
      connect('other');
      await render();
    }
    setWifi(true);
    await advance(60000);
    expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(gallery.finalizeDeviceMediaUpload).not.toHaveBeenCalled();
  }
);

it('reopens the foreground providers and commits the suspended upload after queue and account restoration', async () => {
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const { item, completed, page, profile, prior, gallery, connect, view, render } = await mountInterruptedRun();
  expect(view.state.runtime).toMatchObject({
    status: 'interrupted',
    runId: prior.activeRunId,
    startedAt: prior.lastRunAt,
  });
  discoveryHistory(async (previous) => ({
    token: 'restored',
    permission: fullPermission,
    count: 2,
    items: previous ? [] : undefined,
    changedIds: [],
  }));
  // React Native's Promise fallback calls the finally handler even if the
  // optional foreground timing probe did not survive process loss.
  const requireNative = createRequire(require.resolve('react-native/package.json'));
  const NativePromise = requireNative('promise/setimmediate/es6-extensions');
  requireNative('promise/setimmediate/finally');
  page.mockImplementationOnce(() =>
    NativePromise.resolve({
      items: [completed, item],
      permission: { granted: true },
      hasMore: false,
    })
  );
  connect('other');
  await render();
  expect(page).not.toHaveBeenCalled();
  expect(view.state.runtime).toMatchObject({ status: 'waiting', summary: { uploaded: 1, pending: 1 } });
  connect();
  await render();
  expect(view.state.runtime).toMatchObject({ status: 'complete', error: null, startedAt: prior.lastRunAt });
  expect(view.state.baseline).toBeUndefined();
  expect(profile()).toMatchObject({ activeRunId: null, lastResult: { uploaded: 2, collisionsKept: 1, pending: 0 } });
  expect(gallery.checkDeviceMedia).toHaveBeenCalledOnce();
  expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual(['saved-upload']);
  expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([{ id: 'saved', status: 'uploaded', receiptId: 'receipt' }]);
  expect(db.prepare('SELECT token FROM sync_discovery').get()?.token).toBe('restored');
});

it('retries a failed launch connection, waits for access and reconciles a lost commit response on the same run', async () => {
  const { page, profile, prior, gallery, connect, view, server, render, reconnect } = await mountInterruptedRun();
  server.client.status = 'error';
  reconnect.mockResolvedValueOnce(false);
  await render();
  expect(reconnect).toHaveBeenCalledOnce();
  expect(page).not.toHaveBeenCalled();
  expect(view.state.runtime.status).toBe('waiting');
  connect();
  page.mockResolvedValueOnce({ items: [], permission: { granted: false }, error: 'permission-denied' });
  await render();
  expect(view.state.runtime).toMatchObject({
    status: 'waiting',
    error: 'phone.permission.denied',
    mappingIndex: 0,
  });
  expect(profile().activeRunId).toBe(prior.activeRunId);
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();

  // Core has every byte even though the last chunk response was lost.
  gallery.startDeviceMediaUpload.mockResolvedValueOnce(uploadSession(3)).mockImplementationOnce(async () => ({
    outcome: 'committed',
    mediaId: 'existing-commit',
    receiptId: 'confirmed',
    creationKey: gallery.finalizeDeviceMediaUpload.mock.calls[0][1].creationKey,
  }));
  gallery.finalizeDeviceMediaUpload.mockRejectedValueOnce(new TypeError('response lost'));
  await advance(2000);
  expect(view.state.runtime).toMatchObject({ status: 'waiting', error: null, startedAt: prior.lastRunAt });
  expect(profile().activeRunId).toBe(prior.activeRunId);
  await advance(4000);
  expect(view.state.runtime).toMatchObject({ status: 'complete', error: null, startedAt: prior.lastRunAt });
  expect(profile().lastResult).toMatchObject({ uploaded: 2, collisionsKept: 1, deduplicated: 0, pending: 0 });
  expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual([
    'saved-upload',
    'saved-upload',
  ]);
  expect(gallery.uploadDeviceMediaChunk).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(await readDeviceMediaUploadQueue()).toMatchObject([
    { status: 'uploaded', result: 'uploaded', receiptId: 'confirmed' },
  ]);
});

it.each(['complete', 'canceled', 'disabled'])(
  'does not restart a run already %s during restoration',
  async (status) => {
    const { files, key, prior, page, gallery, connect, render, view } = await mountInterruptedRun();
    // Another owner ended this run while the foreground was restoring its connection.
    files.set(
      key,
      JSON.stringify({ ...prior, enabled: status !== 'disabled', activeRunId: null, nextRunAt: Date.now() + 60000 })
    );
    files.set(
      runtimeKey,
      JSON.stringify({
        runId: prior.activeRunId,
        status: status === 'disabled' ? 'complete' : status,
      })
    );
    connect();
    await render();
    await advance(5000);
    expect(view.state.profile.activeRunId).toBeNull();
    expect(page).not.toHaveBeenCalled();
    expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  }
);
