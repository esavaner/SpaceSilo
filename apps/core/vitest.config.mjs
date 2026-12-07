import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const nativeRuntimeMock = fileURLToPath(new URL('./test/native-runtime.mock.mjs', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^expo-file-system$/, replacement: nativeRuntimeMock },
      { find: /^react-native$/, replacement: nativeRuntimeMock },
    ],
  },
});
