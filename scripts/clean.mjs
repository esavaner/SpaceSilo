import { globSync, lstatSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';

process.chdir(join(import.meta.dirname, '..'));

// Keep cleanup scoped to the active workspace. In particular, never walk data/ or apps/docs/.
const projects = ['.', 'apps/core', 'apps/native', 'apps/shared'];
function remove(path) {
  // An intermediate project directory can be a symlink or a Windows junction.
  let current = '.';
  for (const part of path.split(sep)) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry || entry.isSymbolicLink()) return;
  }
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}

for (const project of projects) {
  for (const output of ['node_modules', 'coverage', '.eslintcache']) remove(join(project, output));
  for (const file of globSync('*.tsbuildinfo', { cwd: project })) remove(join(project, file));
}

remove(join('apps/core', 'build'));
for (const output of ['.expo', 'expo-env.d.ts', 'dist', 'ios/build', 'ios/Pods']) {
  remove(join('apps/native', output));
}

for (const project of [
  'apps/native/android',
  'apps/native/android/app',
  ...globSync('apps/native/modules/*/android'),
]) {
  for (const output of ['build', '.cxx', '.gradle', '.kotlin']) remove(join(project, output));
}
