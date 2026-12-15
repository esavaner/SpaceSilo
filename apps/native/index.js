import '@expo/metro-runtime';
// Android can start the scheduled worker without rendering any routes.
import './src/lib/device-media-sync-task';
import 'expo-router/entry';
