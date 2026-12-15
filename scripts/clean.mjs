import { globSync, rmSync } from 'node:fs';
import { join } from 'node:path';

process.chdir(join(import.meta.dirname, '..'));

// Keep cleanup scoped to the active workspace. In particular, never walk data/ or apps/docs/.
const projects = ['.', 'apps/core', 'apps/native', 'apps/shared'];
const outputs = [
  'node_modules',
  'build',
  'dist',
  'out',
  'coverage',
  '.cache',
  '.turbo',
  '.vite',
  '.eslintcache',
  '.swc',
  '.next',
];

function remove(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}

for (const project of projects) {
  for (const output of outputs) remove(join(project, output));
  for (const file of globSync('*.tsbuildinfo', { cwd: project })) remove(join(project, file));
}

for (const output of ['.expo', 'expo-env.d.ts', 'web-build', 'dist-web', 'ios/build', 'ios/Pods']) {
  remove(join('apps/native', output));
}

for (const project of [
  'apps/native/android',
  'apps/native/android/app',
  ...globSync('apps/native/modules/*/android'),
]) {
  for (const output of ['build', '.cxx', '.gradle', '.kotlin']) remove(join(project, output));
}

if (process.argv.includes('--lockfile')) remove('pnpm-lock.yaml');
