import '@expo/metro-runtime';
// Expo Router uses these history operations on TV browsers as old as Chromium 94.
if (process.env.EXPO_OS === 'web') {
  require('core-js/modules/es.array.find-last');
  require('core-js/modules/es.array.find-last-index');
  require('core-js/modules/es.array.to-spliced');
  // Expo Router stores navigation state by entry ID. A local widget can't change
  // the file URL to /gallery or /settings, but can still push and pop those IDs.
  if (process.env.EXPO_PUBLIC_TIZEN === '1' && typeof window !== 'undefined') {
    for (const method of ['pushState', 'replaceState']) {
      const write = window.history[method].bind(window.history);
      window.history[method] = (state, title) => write(state, title);
    }
  }
}
// Android can start the scheduled worker without rendering any routes.
import './src/lib/device-media-sync-task';
import 'expo-router/entry';
