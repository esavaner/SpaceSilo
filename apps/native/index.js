import '@expo/metro-runtime';
// Expo Router uses these history operations on TV browsers as old as Chromium 94.
if (process.env.EXPO_OS === 'web') {
  require('core-js/modules/es.array.find-last');
  require('core-js/modules/es.array.find-last-index');
  require('core-js/modules/es.array.to-spliced');
}
// Android can start the scheduled worker without rendering any routes.
import './src/lib/device-media-sync-task';
import 'expo-router/entry';
