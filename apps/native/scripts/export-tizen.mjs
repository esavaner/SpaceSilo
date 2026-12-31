import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Keep the signed package outside this directory. Expo cleans the export on each build.
const output = 'build/tizen';
const require = createRequire(import.meta.url);
execFileSync(
  process.execPath,
  [require.resolve('expo/bin/cli'), 'export', '--platform', 'web', '--output-dir', output],
  {
    stdio: 'inherit',
    env: { ...process.env, EXPO_PUBLIC_TIZEN: '1', EXPO_NO_BUNDLE_SPLITTING: '1' },
  }
);
copyFileSync('src/tv/tizen.config.xml', `${output}/config.xml`);
copyFileSync('src/assets/images/tizen-icon.png', `${output}/icon.png`);
