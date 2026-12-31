import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Keep packages outside this directory. Expo cleans the export on each build.
const target = process.argv[2];
if (target !== 'tizen' && target !== 'webos') throw new Error('Expected tizen or webos');
const output = `build/${target}`;
const require = createRequire(import.meta.url);
execFileSync(
  process.execPath,
  [require.resolve('expo/bin/cli'), 'export', '--platform', 'web', '--output-dir', output],
  {
    stdio: 'inherit',
    env: { ...process.env, EXPO_PUBLIC_TV_WIDGET: target, EXPO_NO_BUNDLE_SPLITTING: '1' },
  }
);
copyFileSync(`src/assets/images/${target}-icon.png`, `${output}/icon.png`);
if (target === 'webos') {
  copyFileSync('src/tv/webos.appinfo.json', `${output}/appinfo.json`);
  copyFileSync('src/assets/images/webos-large-icon.png', `${output}/largeIcon.png`);
} else {
  copyFileSync('src/tv/tizen.config.xml', `${output}/config.xml`);
}
