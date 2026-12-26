import { afterEach, expect, it, vi } from 'vitest';
import {
  createSyncRetry,
  sameSyncRun,
  syncDue,
  syncUploadId,
  watchConstraint,
} from '../src/lib/device-media-sync-policy';
import { createDefaultSyncProfile, startSyncRun } from '../src/utils/device-media-sync-state';

afterEach(() => vi.useRealTimers());

function policy(initial, changed) {
  let emit;
  const read = vi.fn(async () => initial);
  const remove = vi.fn();
  const monitor = watchConstraint(
    (update) => {
      emit = update;
      return { remove };
    },
    read,
    changed
  );
  return { ...monitor, emit, read, removed: remove };
}

it('coalesces rapid reconnects even while settling, waits for power, and resumes the same run', async () => {
  vi.useFakeTimers();
  const profile = startSyncRun({ ...createDefaultSyncProfile(), enabled: true }, 'run', 1000, null);
  let running = true;
  const progress = vi.fn();
  const retry = createSyncRetry(async () => {
    if (running || !syncDue(profile) || !(await wifi.check()) || !(await power.check())) return;
    retry.begin();
    progress(startSyncRun(profile, 'run', Date.now(), profile.lastRunAt));
  });
  const wifi = policy(true, retry.change);
  const power = policy(false, retry.change);
  await Promise.all([wifi.check(), power.check()]);
  wifi.emit(false);
  wifi.emit(true);
  wifi.emit(false);
  wifi.emit(true);
  await vi.advanceTimersByTimeAsync(250);
  running = false;
  retry.waiting();
  await vi.advanceTimersByTimeAsync(250);
  expect(progress).not.toHaveBeenCalled();
  power.emit(true);
  await vi.advanceTimersByTimeAsync(199);
  expect(progress).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(progress).toHaveBeenCalledExactlyOnceWith(profile);
  retry.change(true);
  retry.reset();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(progress).toHaveBeenCalledOnce();
});

it('bounds retries and falls back to sampling a missed event, keeping newer listener state on app resume', async () => {
  vi.useFakeTimers();
  const resume = vi.fn();
  const retry = createSyncRetry(resume);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    retry.begin();
    retry.waiting();
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(resume).toHaveBeenCalledOnce();
    resume.mockClear();
  }
  const wifi = policy(false, retry.change);
  expect(await wifi.check()).toBe(false);
  wifi.read.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(await wifi.check()).toBe(true);
  wifi.remove();
  expect(wifi.removed).toHaveBeenCalledOnce();
  const fresh = policy(false, retry.change);
  const sample = fresh.check();
  fresh.emit(true);
  expect(await sample).toBe(true);
  retry.reset();
});

it('rejects stale profiles and scopes upload identity to the original run, mapping and version', () => {
  const profile = {
    ...createDefaultSyncProfile({ serverId: 's', accountId: 'a', personalShelfId: 'g' }),
    enabled: true,
    activeRunId: 'run',
  };
  expect(sameSyncRun(profile, profile)).toBe(true);
  for (const patch of [
    { enabled: false },
    { activeRunId: null },
    { accountId: 'other' },
    { serverId: 'other' },
    { revision: 42 },
    { personalShelfId: 'other' },
  ]) {
    expect(sameSyncRun({ ...profile, ...patch }, profile)).toBe(false);
  }
  expect(syncDue({ ...profile, enabled: false })).toBe(false);
  expect(syncDue({ ...profile, activeRunId: null })).toBe(false);
  const item = { id: 'photo', components: [{ modificationTime: 1, size: 3 }] };
  const key = syncUploadId('run', 1, 'album', item);
  expect(syncUploadId('run', 1, 'album', structuredClone(item))).toBe(key);
  expect(syncUploadId('run', 1, 'other', item)).not.toBe(key);
  expect(syncUploadId('next', 1, 'album', item)).not.toBe(key);
  item.components[0].modificationTime++;
  expect(syncUploadId('run', 1, 'album', item)).not.toBe(key);
});
