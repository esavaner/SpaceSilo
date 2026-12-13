import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const device = fileURLToPath(new URL('./node-device.mjs', import.meta.url));

export default defineConfig({
  resolve: { alias: { 'react-native': device, 'expo-file-system': device } },
  test: { include: ['benchmark/device-media.mjs'], testTimeout: 15 * 60_000 },
});
