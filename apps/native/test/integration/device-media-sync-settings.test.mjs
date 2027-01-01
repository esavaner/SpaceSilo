import { localPhotos, runAsync, target } from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { firstUse, interruptedRun, mountInterruptedRun, runtimeKey } from '../fixtures/device-media-sync-runtime.mjs';
import { fullPermission } from '../fixtures/device-media-sync.mjs';
import { advance } from '../fixtures/react-root.mjs';
import { readDeviceMediaUploadQueue } from '@/lib/device-media-store';

const syncSettings = {
  serverId: target.serverId,
  accountId: target.accountId,
  personalShelfId: 'shelf',
  intervalMinutes: 360,
  wifiOnly: true,
  chargingOnly: false,
  collisionPolicy: 'rename',
};

async function mountDisabledSync() {
  const fixture = await mountInterruptedRun({ fresh: true, enabled: false });
  await fixture.render();
  return fixture;
}

it('requires a saved review for the recovered library before foreground sync can resume', async () => {
  const { view, server, gallery, render, profile } = await mountInterruptedRun({ fresh: true });
  server.client.account.syncReviewId = 'restored';
  await render();
  expect(profile().enabled).toBe(false);
  expect(view.state.runtime.error).toBe('sync.recoveryReview');
  await act(async () => view.state.setEnabled(true));
  expect(gallery.checkDeviceMedia).not.toHaveBeenCalled();
  expect(profile().enabled).toBe(false);
  await act(async () => view.state.saveSettings({ ...syncSettings, syncReviewId: 'restored' }));
  expect(profile()).toMatchObject({ enabled: false, syncReviewId: 'restored' });
  await act(async () => view.state.setEnabled(true));
  await advance(20);
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0].syncReviewId).toBe('restored');
  expect(view.state.runtime.status).toBe('complete');
});

it('cancels the active and queued phone uploads in one durable update', async () => {
  const { view, server, gallery } = await mountDisabledSync();
  server.client.notifications = { upload: vi.fn(async () => {}) };
  gallery.uploadDeviceMediaChunk.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => view.uploads.startUploads(localPhotos(3), target));
  expect(view.uploads.manualItems.map((item) => item.status)).toEqual(['uploading', 'queued', 'queued']);
  runAsync.mockClear();
  await act(async () => view.uploads.cancelRemaining());
  expect(gallery.cancelDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(runAsync.mock.calls.filter(([sql]) => sql.includes('INSERT INTO upload_queue'))).toHaveLength(1);
  expect((await readDeviceMediaUploadQueue()).map((item) => item.status)).toEqual(['canceled', 'canceled', 'canceled']);
  expect(server.client.notifications.upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canceled: 3 }));
});

it('refreshes Gallery on manual settlement without replaying restored or unchanged batches', async () => {
  const { view, server, gallery, item, completed, reopen, queryClient } = await mountDisabledSync();
  server.client.notifications = { upload: vi.fn(async () => {}) };
  const refreshes = () =>
    queryClient.invalidateQueries.mock.calls.filter(([{ queryKey }]) => queryKey[0] === 'gallery');
  const commit = Promise.withResolvers();
  gallery.startDeviceMediaUpload
    .mockResolvedValueOnce({ outcome: 'committed', mediaId: 'existing', receiptId: 'existing-receipt' })
    .mockReturnValueOnce(commit.promise);
  await act(async () => {
    view.uploads.startUploads([completed, item], { serverId: target.serverId });
  });
  await advance(5000);
  expect(view.uploads.manualItems[0].status).toBe('uploaded');
  expect(refreshes()).toHaveLength(0);
  commit.resolve({ outcome: 'committed', mediaId: 'new', receiptId: 'new-receipt' });
  await advance(20);
  expect(refreshes()).toEqual([[{ queryKey: ['gallery', target.serverId, target.accountId] }]]);
  await reopen();
  await advance(5000);
  expect(refreshes()).toHaveLength(1);
  await act(async () => view.state.setEnabled(true));
  await advance(20);
  expect(view.state.runtime.status).toBe('complete');
  expect(refreshes()).toHaveLength(1);
});

it('keeps an automatic batch local until the whole backup ends, including cancellation', async () => {
  const { item, page, render, view, queryClient } = await mountInterruptedRun({ fresh: true });
  const next = Promise.withResolvers();
  page.mockResolvedValueOnce({ items: [item], permission: fullPermission, hasMore: true, nextCursor: 'next' });
  page.mockReturnValueOnce(next.promise);
  await render();
  await advance(5000);
  expect(view.uploads.items[0].status).toBe('uploaded');
  expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  await act(async () => view.state.cancelRun());
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['gallery', target.serverId, target.accountId],
  });
  await act(async () => next.resolve({ items: [], permission: fullPermission, hasMore: false }));
  await advance(60_000);
  expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(3);
});

it('logs one phone upload summary, excluding automatic batches and settled rows restored on launch', async () => {
  const { view, server, gallery, item, completed, reopen } = await mountDisabledSync();
  const upload = vi.fn(async () => {});
  server.client.notifications = { upload };
  gallery.startDeviceMediaUpload.mockResolvedValueOnce({
    outcome: 'committed',
    mediaId: 'existing',
    receiptId: 'existing-receipt',
    placement: 'not-in-target-album',
  });
  let batchId;
  await act(async () => {
    batchId = view.uploads.startUploads([completed, item], { serverId: target.serverId, albumId: 'private' });
  });
  await advance(10);
  expect(upload).toHaveBeenCalledExactlyOnceWith({
    batchId,
    source: 'phone',
    uploaded: 1,
    duplicates: 1,
    skipped: 0,
    canceled: 0,
    failed: 0,
    albumWarning: true,
  });
  await reopen();
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(upload).toHaveBeenCalledOnce();
});

it('backs up without prompting and refreshes Gallery on resume only after a headless run', async () => {
  const { view, media, notifications, page, files, key, profile, queryClient } = await mountDisabledSync();
  const { AppState } = await import('react-native');
  using listener = vi.spyOn(AppState, 'addEventListener');
  const gallery = { queryKey: ['gallery', target.serverId, target.accountId] };
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications).not.toHaveBeenCalled();
  expect(page).toHaveBeenCalled();
  expect(view.state.runtime.status).toBe('complete');
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith(gallery);

  const resume = listener.mock.lastCall[1];
  queryClient.invalidateQueries.mockClear();
  await act(async () => resume('active'));
  expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  files.set(key, JSON.stringify({ ...profile(), lastRunAt: Date.now() }));
  await act(async () => resume('active'));
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith(gallery);
});

it('waits after denial and resumes the same backup once on return from settings', async () => {
  const { view, media, gallery, page, profile } = await mountDisabledSync();
  const { AppState } = await import('react-native');
  using listener = vi.spyOn(AppState, 'addEventListener');
  const denied = { ...firstUse, status: 'denied' };
  page.mockResolvedValueOnce({ permission: denied, items: [], error: 'permission-denied' });
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(view.state.runtime).toMatchObject({ status: 'waiting', error: 'phone.permission.denied' });
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
  const runId = profile().activeRunId;
  const resume = listener.mock.lastCall[1];
  await act(async () => {
    resume('active');
    resume('active');
  });
  await advance(2000);
  expect(view.state.runtime).toMatchObject({ status: 'complete', runId });
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenCalledOnce();
});

it.each([
  {
    permission: { ...firstUse, status: 'denied', canAskAgain: false },
    expected: { status: 'waiting', error: 'phone.permission.denied' },
  },
  {
    permission: { granted: true, status: 'limited', accessPrivileges: 'limited' },
    expected: { summary: { incompleteScopes: 1, attention: 1 } },
  },
])('reports $permission.status photo access without prompting when backup starts', async ({ permission, expected }) => {
  const { view, media, page } = await mountDisabledSync();
  page.mockResolvedValueOnce({ permission, items: [], hasMore: false });
  await act(async () => view.state.setEnabled(true));
  await advance(10);
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(view.state.runtime).toMatchObject(expected);
});

it('shows the Sync notice before setup and rechecks notifications on return from settings', async () => {
  const { AppState } = await import('react-native');
  using listener = vi.spyOn(AppState, 'addEventListener');
  const { view, notificationStatus, notifications, files, key, reopen, render } = await mountDisabledSync();
  expect(view.notificationsOff).toBeUndefined();
  files.delete(key);
  notificationStatus.mockResolvedValue({ status: 'denied' });
  await reopen();
  expect(view.notificationsOff).toBe(true);
  notificationStatus.mockResolvedValue({ status: 'granted' });
  await act(async () => {
    for (const [, resume] of listener.mock.calls) resume('active');
  });
  view.notificationsOff = false;
  await render();
  expect(view.notificationsOff).toBe(false);
  expect(notifications).not.toHaveBeenCalled();
});

it('waits without asking for permissions in a headless run', async () => {
  const { task, page, media, notifications, gallery } = await interruptedRun();
  page.mockResolvedValueOnce({ permission: firstUse, items: [], error: 'permission-denied' });
  expect(await task()).toBe(true);
  expect(page).toHaveBeenCalledOnce();
  expect(media.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications).not.toHaveBeenCalled();
  expect(gallery.startDeviceMediaUpload).not.toHaveBeenCalled();
});

it('keeps a newly saved disabled profile idle and its queue empty across relaunch', async () => {
  const { files, key, view, render, reopen, page } = await mountInterruptedRun({ fresh: true });
  files.delete(key);
  await reopen();
  await act(async () => view.state.saveSettings(syncSettings));
  expect(view.state.profile).toMatchObject({ enabled: false, lastRunAt: null, lastResult: null });
  expect(view.status).toBe('sync.status.idle');
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  view.showQueue = true;
  await render();
  expect(view.emptyQueue).toBe(true);
  expect(view.progress).toBeUndefined();
  view.showQueue = false;
  // Older versions wrote an empty completion when disabling or switching destinations.
  files.set(runtimeKey, JSON.stringify({ status: 'complete', runId: null }));
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  expect(page).not.toHaveBeenCalled();
});

it('returns to idle if disabled while waiting for the first run to start', async () => {
  const { view, setWifi, render, reopen, page } = await mountInterruptedRun({ fresh: true });
  setWifi(false, false);
  await render();
  expect(view.status).toBe('sync.status.waiting');
  expect(view.editDisabled).toBe(true);
  await act(async () => view.state.setEnabled(false));
  await reopen();
  expect(view.status).toBe('sync.status.idle');
  expect(view.editDisabled).toBe(false);
  expect(page).not.toHaveBeenCalled();
});

it("clears the previous account's completion when saving a new destination", async () => {
  const { view, render, reopen } = await mountInterruptedRun({ fresh: true });
  await render();
  expect(view.status).toBe('sync.status.complete');
  await act(async () => view.state.setEnabled(false));
  await act(async () => view.state.saveSettings({ ...syncSettings, accountId: 'other' }));
  expect(view.status).toBe('sync.status.idle');
  await reopen();
  expect(view.state.profile).toMatchObject({ accountId: 'other', lastRunAt: null, lastResult: null });
  expect(view.state.runtime.runId).toBeNull();
  expect(view.status).toBe('sync.status.idle');
});

it.each(['complete', 'failed', 'canceled'])('preserves a %s run across disable and relaunch', async (status) => {
  const { view, page, render, reopen } = await mountInterruptedRun({ fresh: true });
  if (status === 'failed') page.mockRejectedValueOnce(new Error('scan failed'));
  if (status === 'canceled') page.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(view.state.profile.lastRunAt).toBeTruthy();
  if (status === 'canceled') await act(async () => view.state.cancelRun());
  expect(view.status).toBe('sync.status.' + status);
  view.showQueue = true;
  await reopen();
  expect(view.result).toBe({ complete: 'sync.completed', failed: 'sync.issues', canceled: 'sync.canceled' }[status]);
  expect(view.progress).toBeUndefined();
  view.showQueue = false;
  await render();
  await act(async () => view.state.setEnabled(false));
  expect(view.status).toBe('sync.status.' + status);
  await reopen();
  expect(view.status).toBe('sync.status.' + status);
  expect(page).toHaveBeenCalledOnce();
});
