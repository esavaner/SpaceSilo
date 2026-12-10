import { createRequire, Module } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureDeviceMediaSyncNotificationPermission } from '../src/lib/device-media-sync-notifications';

vi.mock('react-native', () => ({
  Platform: { OS: 'android', isTV: false },
}));
vi.mock('@/i18n', () => ({ default: { t: (key) => key } }));
vi.mock('@/utils/storage', () => ({ storage: {} }));

const require = createRequire(import.meta.url);
const notificationsPath = require.resolve('expo-notifications');
const originalModule = require.cache[notificationsPath];
const getPermissionsAsync = vi.fn();
const requestPermissionsAsync = vi.fn();
const setNotificationHandler = vi.fn();
const setNotificationChannelAsync = vi.fn();

beforeEach(() => {
  getPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
  requestPermissionsAsync.mockResolvedValue({ status: 'granted' });
  const notificationsModule = new Module(notificationsPath);
  notificationsModule.loaded = true;
  notificationsModule.exports = {
    getPermissionsAsync,
    requestPermissionsAsync,
    setNotificationHandler,
    setNotificationChannelAsync,
    AndroidImportance: { LOW: 2 },
  };
  require.cache[notificationsPath] = notificationsModule;
});

afterEach(() => {
  if (originalModule) require.cache[notificationsPath] = originalModule;
  else delete require.cache[notificationsPath];
  vi.resetAllMocks();
});

describe('device media sync notifications', () => {
  it('requests notification permission using the bundled native module', async () => {
    expect(await ensureDeviceMediaSyncNotificationPermission()).toBe(true);
    expect(setNotificationHandler).toHaveBeenCalledOnce();
    expect(setNotificationChannelAsync).toHaveBeenCalledOnce();
    expect(requestPermissionsAsync).toHaveBeenCalledOnce();
  });
});
