import { act, createElement, StrictMode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { useStartupPermissions } from '../src/hooks/useStartupPermissions';

const { platform, appState, read, photos, notifications, saved } = vi.hoisted(() => ({
  saved: new Map(),
  platform: { OS: 'android', isTV: false },
  appState: { currentState: 'active', addEventListener: vi.fn() },
  read: vi.fn(),
  photos: vi.fn(),
  notifications: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: platform, AppState: appState }));
vi.mock('expo-constants', () => ({ default: { appOwnership: null } }));
vi.mock('@/utils/storage', () => ({
  storage: {
    getSync: (key) => saved.get(key),
    set: async (key, value) => saved.set(key, value),
  },
}));
vi.mock('@/utils/device-media-status', () => vi.importActual('../src/utils/device-media-status'));
vi.mock('@/lib/device-media-library', () => ({
  readDeviceMediaPermission: read,
  requestDeviceMediaPermission: photos,
}));
vi.mock('@/lib/device-media-sync-notifications', () => ({
  readSyncNotificationPermission: async () => ({
    granted: false,
    status: platform.OS === 'android' ? 'denied' : 'undetermined',
    canAskAgain: true,
  }),
  requestSyncNotificationPermission: notifications,
}));

beforeEach(() => {
  vi.resetAllMocks();
  saved.clear();
  platform.OS = 'android';
  platform.isTV = false;
  appState.currentState = 'active';
  appState.addEventListener.mockReturnValue({ remove: vi.fn() });
  read.mockResolvedValue({ granted: false, status: 'undetermined', canAskAgain: true });
});

it('offers Android photo access once when Expo remembers a request but Android still allows a prompt', async () => {
  read.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true });
  photos.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true });
  const root = createTestRoot();
  await startup(root);
  expect(photos).toHaveBeenCalledOnce();
  expect(notifications).toHaveBeenCalledOnce();
  expect(photos).toHaveBeenCalledBefore(notifications);
  await startup(root);
  expect(photos).toHaveBeenCalledOnce();
  expect(notifications).toHaveBeenCalledOnce();
});

it.each([
  { granted: false, status: 'denied', canAskAgain: false },
  { granted: true, status: 'limited', canAskAgain: true },
  { granted: true, status: 'granted', canAskAgain: true },
])('does not ask for blocked or granted Android photo access (%o)', async (permission) => {
  read.mockResolvedValue(permission);
  await startup();
  expect(photos).not.toHaveBeenCalled();
  expect(notifications).toHaveBeenCalledOnce();
});

async function startup(root = createTestRoot()) {
  const enter = vi.fn();
  function Gate() {
    if (useStartupPermissions()) enter();
    return null;
  }
  await act(async () => root.render(createElement(StrictMode, null, createElement(Gate))));
  return enter;
}

it('waits for the foreground and both prompts before entering the app, even after denial', async () => {
  appState.currentState = 'background';
  const media = Promise.withResolvers();
  const alerts = Promise.withResolvers();
  photos.mockReturnValue(media.promise);
  notifications.mockReturnValue(alerts.promise);
  const enter = await startup();
  expect(read).not.toHaveBeenCalled();
  const resume = async () => {
    appState.currentState = 'active';
    await act(async () => appState.addEventListener.mock.lastCall[1]('active'));
  };
  await resume();
  expect(photos).toHaveBeenCalledOnce();
  expect(notifications).not.toHaveBeenCalled();
  appState.currentState = 'inactive';
  await act(async () => media.resolve({ granted: false, status: 'denied' }));
  expect(notifications).not.toHaveBeenCalled();
  await resume();
  expect(notifications).toHaveBeenCalledOnce();
  expect(enter).not.toHaveBeenCalled();
  await act(async () => alerts.resolve(false));
  expect(enter).toHaveBeenCalled();
});

it.each(['denied', 'limited', 'granted'])('preserves %s photo access on iOS', async (status) => {
  platform.OS = 'ios';
  read.mockResolvedValue({ granted: status !== 'denied', status, canAskAgain: true });
  const enter = await startup();
  expect(photos).not.toHaveBeenCalled();
  expect(notifications).toHaveBeenCalledOnce();
  expect(enter).toHaveBeenCalled();
});

it('continues past failures in either native permission API', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    photos.mockRejectedValue(new Error('photo access unavailable'));
    notifications.mockRejectedValue(new Error('notifications unavailable'));
    const enter = await startup();
    expect(warning).toHaveBeenCalledTimes(2);
    expect(enter).toHaveBeenCalled();
  } finally {
    warning.mockRestore();
  }
});

it.each([
  ['web', false],
  ['android', true],
  ['ios', true],
])('skips startup permissions on %s (TV %s)', async (os, tv) => {
  platform.OS = os;
  platform.isTV = tv;
  const enter = await startup();
  expect(enter).toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(notifications).not.toHaveBeenCalled();
});
