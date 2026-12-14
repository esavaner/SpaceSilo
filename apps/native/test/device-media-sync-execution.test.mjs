import { expect, it, vi } from 'vitest';
import { claimSyncExecution } from '../src/lib/device-media-sync-execution';

const app = vi.hoisted(() => ({ currentState: 'active', addEventListener: vi.fn(() => ({ remove: vi.fn() })) }));
vi.mock('react-native', () => ({
  AppState: app,
  Platform: { OS: 'android' },
  AppRegistry: { registerHeadlessTask: vi.fn() },
}));

const state = (next) => app.addEventListener.mock.calls.at(-1)[1](next);
function bridge() {
  const native = {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    claim: vi.fn(async () => true),
    begin: vi.fn(async () => true),
    progress: vi.fn(),
    release: vi.fn(),
  };
  return native;
}

it('keeps one owner across minimize, lock and return, then ignores duplicate and stale callbacks', async () => {
  const stop = vi.fn();
  const native = bridge();
  const owner = await claimSyncExecution('first', false, stop, native);
  expect(await owner.begin('channel', 'title', 'body', 'cancel')).toBe(true);
  state('inactive');
  state('background');
  expect(await claimSyncExecution('duplicate', true, stop, native)).toBeNull();
  state('active');
  expect(stop).not.toHaveBeenCalled();
  const expired = native.addListener.mock.calls[0][1];
  expired({ token: 'other', cancel: true });
  expired({ token: 'first', cancel: false, at: Date.now() - 1500 });
  expired({ token: 'first', cancel: true });
  await owner.progress('late');
  expect(native.progress).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledExactlyOnceWith(false, expect.any(Number));
  expect(stop.mock.calls[0][1]).toBeGreaterThanOrEqual(1500);
  expect(await claimSyncExecution('return', false, stop, native)).toBeNull();
  await Promise.all([owner.release(), owner.release()]);
  expect(native.release).toHaveBeenCalledExactlyOnceWith('first');

  const resumed = await claimSyncExecution('resumed', false, stop, native);
  expired({ token: 'first', cancel: true });
  expect(stop).toHaveBeenCalledOnce();
  native.addListener.mock.calls.at(-1)[1]({ token: 'resumed', cancel: true, at: Date.now() });
  expect(stop).toHaveBeenLastCalledWith(true, expect.any(Number));
  await resumed.release();
});

it('pauses on minimize if denied and hands a scheduled attempt back after settlement', async () => {
  const stop = vi.fn();
  const native = bridge();
  native.begin.mockResolvedValueOnce(false);
  const owner = await claimSyncExecution('visible', false, stop, native);
  expect(await owner.begin('channel', 'title', 'body', 'cancel')).toBe(false);
  state('inactive');
  expect(stop).not.toHaveBeenCalled();
  state('background');
  expect(stop).toHaveBeenCalledExactlyOnceWith(false, 0);
  await owner.release();

  const task = await claimSyncExecution('task', true, stop, native);
  expect(await task.begin('channel', 'title', 'body', 'cancel')).toBe(false);
  expect(native.begin).toHaveBeenCalledOnce();
  state('active');
  expect(stop).toHaveBeenCalledTimes(2);
  await task.release();
  native.claim.mockResolvedValueOnce(false);
  expect(await claimSyncExecution('contender', false, stop, native)).toBeNull();
  expect(native.release).toHaveBeenCalledTimes(2);
  const next = await claimSyncExecution('next', false, stop, native);
  await next.release();
});
