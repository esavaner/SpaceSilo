import { Platform } from 'react-native';
import { runHeadlessDeviceMediaSync } from './device-media-sync-background';

const BACKGROUND_TASK = 'spacesilo-device-media-sync';
let mountedRunner: (() => Promise<boolean>) | undefined;

export function attachSyncRunner(run: () => Promise<boolean>) {
  mountedRunner = run;
  return () => {
    if (mountedRunner === run) mountedRunner = undefined;
  };
}

if (Platform.OS !== 'web' && !Platform.isTV) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const BackgroundTask = require('expo-background-task') as typeof import('expo-background-task');
  TaskManager.defineTask(BACKGROUND_TASK, async () => {
    const { Success, Failed } = BackgroundTask.BackgroundTaskResult;
    try {
      return (await (mountedRunner ?? runHeadlessDeviceMediaSync)()) ? Success : Failed;
    } catch {
      return Failed;
    }
  });
}

export async function scheduleDeviceMediaSync(enabled: boolean, intervalMinutes: number) {
  if (Platform.OS === 'web' || Platform.isTV) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const BackgroundTask = require('expo-background-task') as typeof import('expo-background-task');
  if (!enabled) {
    await BackgroundTask.unregisterTaskAsync(BACKGROUND_TASK).catch(() => undefined);
    return;
  }
  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
  await BackgroundTask.registerTaskAsync(BACKGROUND_TASK, {
    minimumInterval: Math.max(15, intervalMinutes),
  });
}
