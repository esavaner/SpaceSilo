import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

const device = join(import.meta.dirname, 'node-device.mjs');

export default defineConfig({
  resolve: { alias: { 'react-native': device, 'expo-file-system': device } },
  test: { include: ['benchmark/device-media.mjs'], testTimeout: 15 * 60_000 },
});
