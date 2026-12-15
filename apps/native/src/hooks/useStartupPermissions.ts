import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { readDeviceMediaPermission, requestDeviceMediaPermission } from '@/lib/device-media-library';
import {
  readSyncNotificationPermission,
  requestSyncNotificationPermission,
} from '@/lib/device-media-sync-notifications';
import { resolveDeviceMediaCapability } from '@/utils/device-media-status';
import { storage } from '@/utils/storage';

async function requestOnce(
  key: string,
  read: () => Promise<{ status: string; granted: boolean; canAskAgain: boolean } | undefined>,
  request: () => Promise<unknown>
) {
  const permission = await read();
  if (!permission?.canAskAgain || permission.granted) return;

  // Expo can report "denied" for a requestable Android permission, including after
  // a previous build asked. Remember each startup prompt independently.
  if (Platform.OS === 'android') {
    if (storage.getSync(key)) return;
  } else if (permission.status !== 'undetermined') return;

  await request();
  if (Platform.OS === 'android') await storage.set(key, '1');
}

const prompts = [
  () => requestOnce('deviceMediaPermissionRequested', readDeviceMediaPermission, requestDeviceMediaPermission),
  () =>
    requestOnce(
      'syncNotificationPermissionRequested',
      readSyncNotificationPermission,
      requestSyncNotificationPermission
    ),
];

export function useStartupPermissions() {
  const [ready, setReady] = useState(
    () => resolveDeviceMediaCapability(Platform.OS, Constants.appOwnership, Platform.isTV) !== 'available'
  );

  useEffect(() => {
    if (ready) return;
    let disposed = false;
    let subscription: ReturnType<typeof AppState.addEventListener> | undefined;

    // A native dialog can temporarily put the app in the background.
    const waitForForeground = async () => {
      if (AppState.currentState === 'active') return;
      await new Promise<void>((resolve) => {
        subscription = AppState.addEventListener('change', (state) => {
          if (state !== 'active') return;
          subscription?.remove();
          resolve();
        });
      });
    };

    const run = async () => {
      for (const request of prompts) {
        await waitForForeground();
        if (disposed) return;
        try {
          await request();
        } catch (error) {
          console.warn('Could not request startup permission', error);
        }
      }
      if (!disposed) setReady(true);
    };
    void run();
    return () => {
      disposed = true;
      subscription?.remove();
    };
  }, [ready]);

  return ready;
}
