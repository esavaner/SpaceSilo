import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': join(import.meta.dirname, 'src') } },
  // Concurrent Expo and React imports can exhaust the first test's timeout on busy machines.
  test: { maxWorkers: '50%' },
});
