import { Platform } from 'react-native';
import i18n from '@/i18n';
import type { SyncProgress } from './device-media-sync-progress';
import type { SyncExecution } from './device-media-sync-execution';
import { formatSyncProgress } from '../utils/device-media-sync-text';
import { storage } from '@/utils/storage';

const CHANNEL_ID = 'device-media-sync-progress';
const NOTIFICATION_ID = 'spacesilo-device-media-sync';
const NOTIFICATION_ID_KEY = 'deviceMediaSyncProgressNotificationId';
const NOTIFICATION_PROGRESS_KEY = 'deviceMediaSyncProgressNotificationKey';
const NOTIFICATION_UPDATE_INTERVAL_MS = 3_000;
let lastBody: string | undefined;
let service: SyncExecution | undefined;

let updateQueue: Promise<void> = Promise.resolve();
let notificationsModule: typeof import('expo-notifications') | null = null;
let lastProgressUpdateAt = 0;
let pendingProgress: SyncProgress | null = null;
let progressTimer: ReturnType<typeof setTimeout> | null = null;

const loadNotifications = () => {
  if (Platform.OS === 'web' || Platform.isTV) return null;
  if (!notificationsModule) {
    // Keep native loading lazy without Metro's async development-bundle loader.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    notificationsModule = require('expo-notifications') as typeof import('expo-notifications');
    notificationsModule.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: Platform.OS === 'android',
        shouldShowList: true,
      }),
    });
  }
  return notificationsModule;
};

export function listenForSyncNotification(openSync: () => void) {
  const notifications = loadNotifications();
  if (!notifications) return;
  const handle = (response: import('expo-notifications').NotificationResponse | null) => {
    const request = response?.notification.request;
    if (request?.identifier !== NOTIFICATION_ID || request.content.data?.url !== '/sync') return;
    notifications.clearLastNotificationResponse();
    openSync();
  };
  const subscription = notifications.addNotificationResponseReceivedListener(handle);
  handle(notifications.getLastNotificationResponse());
  return () => subscription.remove();
}

const prepareChannel = async () => {
  const Notifications = loadNotifications();
  if (!Notifications || Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: i18n.t('deviceMedia.sync.notifications.channel'),
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    vibrationPattern: [],
    enableVibrate: false,
  });
};

export async function beginSyncExecution(execution: SyncExecution, progress: SyncProgress) {
  const body = formatSyncProgress(i18n.t.bind(i18n), progress);
  if (Platform.OS === 'android') {
    await clearDeviceMediaSyncProgressNotification();
    await prepareChannel();
  }
  const started = await execution.begin(
    CHANNEL_ID,
    i18n.t('deviceMedia.sync.notifications.title'),
    body,
    i18n.t('deviceMedia.sync.actions.cancelRun')
  );
  if (started && Platform.OS === 'android') {
    service = execution;
    lastBody = body;
    lastProgressUpdateAt = Date.now();
  }
  return started;
}

export async function endSyncExecution(execution: SyncExecution) {
  if (service === execution) {
    await clearDeviceMediaSyncProgressNotification();
    service = undefined;
  }
  await execution.release();
}

export const ensureDeviceMediaSyncNotificationPermission = async () => {
  if (Platform.OS === 'web' || Platform.isTV) return false;
  const Notifications = loadNotifications();
  if (!Notifications) return false;
  await prepareChannel();
  const current = await Notifications.getPermissionsAsync();
  if (current.status === 'granted') return true;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.status === 'granted';
};

const clearLegacyNotification = async (Notifications: typeof import('expo-notifications')) => {
  const notificationId = await storage.get(NOTIFICATION_ID_KEY);
  if (!notificationId) return;
  if (notificationId && notificationId !== NOTIFICATION_ID) {
    await Notifications.dismissNotificationAsync(notificationId).catch(() => undefined);
  }
  await storage.delete(NOTIFICATION_ID_KEY);
  await storage.delete(NOTIFICATION_PROGRESS_KEY);
};

const dismissStoredNotification = async () => {
  const Notifications = loadNotifications();
  if (!Notifications) return;
  lastBody = undefined;
  await Notifications.dismissNotificationAsync(NOTIFICATION_ID).catch(() => undefined);
  await clearLegacyNotification(Notifications);
};

export const clearDeviceMediaSyncProgressNotification = async () => {
  if (Platform.OS === 'web' || Platform.isTV) return;
  lastProgressUpdateAt = 0;
  pendingProgress = null;
  if (progressTimer) clearTimeout(progressTimer);
  progressTimer = null;
  updateQueue = updateQueue
    .catch(() => undefined)
    .then(dismissStoredNotification)
    .catch((error) => console.warn('Failed to clear device media sync notification', error));
  await updateQueue;
};

const flushProgressNotification = () => {
  const progress = pendingProgress;
  pendingProgress = null;
  progressTimer = null;
  if (!progress) return updateQueue;
  lastProgressUpdateAt = Date.now();
  const update = async () => {
    const body = formatSyncProgress(i18n.t.bind(i18n), progress);
    if (service) {
      if (body !== lastBody) await service.progress(body);
      lastBody = body;
      return;
    }
    const Notifications = loadNotifications();
    if (!Notifications) return;
    const permissions = await Notifications.getPermissionsAsync();
    if (permissions.status !== 'granted') {
      if (lastBody) await dismissStoredNotification();
      return;
    }
    if (lastBody === body) return;
    if (!lastBody) {
      await prepareChannel();
      await clearLegacyNotification(Notifications);
    }
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIFICATION_ID,
      content: {
        title: i18n.t('deviceMedia.sync.notifications.title'),
        body,
        sound: false,
        sticky: Platform.OS === 'android',
        autoDismiss: false,
        priority: Platform.OS === 'android' ? Notifications.AndroidNotificationPriority.LOW : undefined,
        data: { url: '/sync' },
      },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
    });
    lastBody = body;
  };
  updateQueue = updateQueue.catch(() => undefined).then(update);
  return updateQueue.catch((error) => console.warn('Failed to update device media sync notification', error));
};

export const updateDeviceMediaSyncProgressNotification = async (progress: SyncProgress) => {
  if (Platform.OS === 'web' || Platform.isTV) return;
  pendingProgress = progress;
  if (progress.activity === 'waiting') {
    if (progressTimer) clearTimeout(progressTimer);
    return flushProgressNotification();
  }
  if (progressTimer) return;
  const delay = Math.max(0, NOTIFICATION_UPDATE_INTERVAL_MS - (Date.now() - lastProgressUpdateAt));
  if (delay > 0) {
    progressTimer = setTimeout(() => void flushProgressNotification(), delay);
    return;
  }
  await flushProgressNotification();
};
