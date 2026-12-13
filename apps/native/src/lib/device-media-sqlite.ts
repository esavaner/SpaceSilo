export const openDeviceMediaDatabase = () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { openDatabaseAsync } = require('expo-sqlite') as typeof import('expo-sqlite');
  return openDatabaseAsync('device-media.db');
};
