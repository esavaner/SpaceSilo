import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const webStorage = () => (typeof localStorage === 'undefined' ? undefined : localStorage);

export const storage = {
  // Sync read (SecureStore.getItem is sync since SDK 51) lets providers start with the saved value instead of flashing a default.
  getSync: (key: string) => {
    if (Platform.OS === 'web') return webStorage()?.getItem(key) ?? null;
    try {
      return SecureStore.getItem(key);
    } catch {
      // Unreadable keystore entry must not crash startup; caller falls back to its default.
      return null;
    }
  },
  get: async (key: string) => {
    if (Platform.OS === 'web') return webStorage()?.getItem(key) ?? null;
    return SecureStore.getItemAsync(key);
  },
  set: async (key: string, value: string) => {
    if (Platform.OS === 'web') return webStorage()?.setItem(key, value);
    await SecureStore.setItemAsync(key, value);
  },
  delete: async (key: string) => {
    if (Platform.OS === 'web') return webStorage()?.removeItem(key);
    await SecureStore.deleteItemAsync(key);
  },
};
