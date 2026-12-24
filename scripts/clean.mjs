import { globSync, lstatSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';

process.chdir(join(import.meta.dirname, '..'));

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

// Only remove generated files in known workspace projects.
const outputs = globSync([
  '{.,apps/core,apps/native,apps/shared}/{node_modules,coverage,.eslintcache,*.tsbuildinfo}',
  'apps/core/build',
  'apps/native/{.expo,expo-env.d.ts,dist,build,ios/build,ios/Pods}',
  'apps/native/{android,android/app,modules/*/android}/{build,.cxx,.gradle,.kotlin}',
]);
for (const path of outputs) remove(path);
