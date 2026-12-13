import { Platform } from 'react-native';
import i18n from '@/i18n';
import { storage } from '@/utils/storage';

const CHANNEL_ID = 'device-media-sync-progress';
const NOTIFICATION_ID_KEY = 'deviceMediaSyncProgressNotificationId';
const NOTIFICATION_PROGRESS_KEY = 'deviceMediaSyncProgressNotificationKey';
const NOTIFICATION_UPDATE_INTERVAL_MS = 1_000;

let updateQueue: Promise<void> = Promise.resolve();
let notificationsModule: typeof import('expo-notifications') | null = null;
let lastProgressUpdateAt = 0;
let pendingProgress: DeviceMediaSyncNotificationProgress | null = null;
let progressTimer: ReturnType<typeof setTimeout> | null = null;

const loadNotifications = async () => {
  if (Platform.OS === 'web' || Platform.isTV) return null;
  if (!notificationsModule) {
    // Keep native loading lazy without Metro's async development-bundle loader.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    notificationsModule = require('expo-notifications') as typeof import('expo-notifications');
    notificationsModule.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
  }
  return notificationsModule;
};

const prepareChannel = async () => {
  const Notifications = await loadNotifications();
  if (!Notifications || Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: i18n.t('deviceMedia.sync.notifications.channel'),
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    vibrationPattern: [],
    enableVibrate: false,
  });
};

export const ensureDeviceMediaSyncNotificationPermission = async () => {
  if (Platform.OS === 'web' || Platform.isTV) return false;
  const Notifications = await loadNotifications();
  if (!Notifications) return false;
  await prepareChannel();
  const current = await Notifications.getPermissionsAsync();
  if (current.status === 'granted') return true;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.status === 'granted';
};

const dismissStoredNotification = async () => {
  const Notifications = await loadNotifications();
  if (!Notifications) return;
  const notificationId = await storage.get(NOTIFICATION_ID_KEY);
  if (notificationId) {
    await Notifications.dismissNotificationAsync(notificationId).catch(() => undefined);
  }
  await storage.delete(NOTIFICATION_ID_KEY);
  await storage.delete(NOTIFICATION_PROGRESS_KEY);
};

export const clearDeviceMediaSyncProgressNotification = async () => {
  if (Platform.OS === 'web' || Platform.isTV) return;
  pendingProgress = null;
  if (progressTimer) clearTimeout(progressTimer);
  progressTimer = null;
  updateQueue = updateQueue
    .catch(() => undefined)
    .then(dismissStoredNotification)
    .catch((error) => console.warn('Failed to clear device media sync notification', error));
  await updateQueue;
};

export type DeviceMediaSyncNotificationProgress =
  | { phase: 'scanning'; scopeCurrent: number; scopeTotal: number }
  | { phase: 'uploading'; current: number; total: number; scopeCurrent: number; scopeTotal: number }
  | { phase: 'waiting' };

const flushProgressNotification = () => {
  const progress = pendingProgress;
  pendingProgress = null;
  progressTimer = null;
  if (!progress) return updateQueue;
  lastProgressUpdateAt = Date.now();
  const update = async () => {
    const Notifications = await loadNotifications();
    if (!Notifications) return;
    const permissions = await Notifications.getPermissionsAsync();
    if (permissions.status !== 'granted') return;
    const progressKey = JSON.stringify(progress);
    const previousProgressKey = await storage.get(NOTIFICATION_PROGRESS_KEY);
    const previousNotificationId = await storage.get(NOTIFICATION_ID_KEY);
    if (previousProgressKey === progressKey && previousNotificationId) {
      const presented = await Notifications.getPresentedNotificationsAsync();
      if (presented.some((notification) => notification.request.identifier === previousNotificationId)) {
        return;
      }
    }
    await prepareChannel();
    await dismissStoredNotification();

    const body =
      progress.phase === 'uploading'
        ? i18n.t('deviceMedia.sync.notifications.uploading', progress)
        : progress.phase === 'scanning'
          ? i18n.t('deviceMedia.sync.notifications.scanning', progress)
          : i18n.t('deviceMedia.sync.notifications.waiting');
    const notificationId = await Notifications.scheduleNotificationAsync({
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
    await storage.set(NOTIFICATION_ID_KEY, notificationId);
    await storage.set(NOTIFICATION_PROGRESS_KEY, progressKey);
  };
  updateQueue = updateQueue.catch(() => undefined).then(update);
  return updateQueue.catch((error) => console.warn('Failed to update device media sync notification', error));
};

export const updateDeviceMediaSyncProgressNotification = async (progress: DeviceMediaSyncNotificationProgress) => {
  if (Platform.OS === 'web' || Platform.isTV) return;
  pendingProgress = progress;
  if (progressTimer) return;
  const delay = Math.max(0, NOTIFICATION_UPDATE_INTERVAL_MS - (Date.now() - lastProgressUpdateAt));
  if (delay > 0) {
    progressTimer = setTimeout(() => void flushProgressNotification(), delay);
    return;
  }
  await flushProgressNotification();
};
