import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import appConfig from '../app.config.js';

export async function writeWidgetAssets(target, output) {
  const { icon } = appConfig().expo;
  await sharp(icon).resize(target === 'tizen' ? 117 : 80).toFile(`${output}/icon.png`);
  if (target === 'webos') {
    copyFileSync('src/tv/webos.appinfo.json', `${output}/appinfo.json`);
    await sharp(icon).resize(130).toFile(`${output}/largeIcon.png`);
  } else {
    copyFileSync('src/tv/tizen.config.xml', `${output}/config.xml`);
  }
}

if (import.meta.main) {
  const target = process.argv[2];
  if (target !== 'tizen' && target !== 'webos') throw new Error('Expected tizen or webos');
  // Keep packages outside this directory. Expo cleans the export on each build.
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
  await writeWidgetAssets(target, output);
}
