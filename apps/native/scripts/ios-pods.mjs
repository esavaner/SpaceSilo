import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';

// Keep the reviewed lock outside the directory replaced by clean Expo prebuilds.
const tv = process.env.EXPO_TV === '1' || process.env.EXPO_TV === 'true';
const platform = tv ? 'tvos' : 'ios';
const lock = tv ? 'Podfile.tvos.lock' : 'Podfile.lock';
const locked = existsSync(lock);
const frozen = locked && !process.argv.includes('--update');
if (process.env.CI && !frozen) {
  throw new Error(`Review and commit apps/native/${lock} on macOS before building in CI.`);
}
if (!existsSync('ios/Podfile')) {
  execFileSync('expo', ['prebuild', '--platform', 'ios', '--no-install'], { stdio: 'inherit' });
}
// Both targets use ios/. Never install pods or copy a lock into the other target.
if (!readFileSync('ios/Podfile', 'utf8').includes(`platform :${platform},`)) {
  throw new Error(`Save local iOS changes, then run pnpm --filter @repo/native prebuild:ios for ${platform}.`);
}
if (locked) copyFileSync(lock, 'ios/Podfile.lock');
execFileSync('pod', frozen ? ['install', '--deployment'] : ['install'], { cwd: 'ios', stdio: 'inherit' });
if (!frozen) {
  copyFileSync('ios/Podfile.lock', lock);
  console.log(`Review and commit apps/native/${lock} before sharing this build.`);
}
