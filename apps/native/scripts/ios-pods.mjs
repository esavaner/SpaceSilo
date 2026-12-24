import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';

// Keep the reviewed lock outside the directory replaced by clean Expo prebuilds.
const locked = existsSync('Podfile.lock');
const frozen = locked && !process.argv.includes('--update');
if (process.env.CI && !frozen) {
  throw new Error('Review and commit apps/native/Podfile.lock on macOS before building iOS in CI.');
}
if (!existsSync('ios/Podfile')) {
  execFileSync('expo', ['prebuild', '--platform', 'ios', '--no-install'], { stdio: 'inherit' });
}
if (locked) copyFileSync('Podfile.lock', 'ios/Podfile.lock');
execFileSync('pod', frozen ? ['install', '--deployment'] : ['install'], { cwd: 'ios', stdio: 'inherit' });
if (!frozen) {
  copyFileSync('ios/Podfile.lock', 'Podfile.lock');
  console.log('Review and commit apps/native/Podfile.lock before sharing this build.');
}
