import { defineConfig } from 'rolldown';
import pkg from './package.json' with { type: 'json' };

const packages = Object.keys(pkg.dependencies).filter((name) => name !== '@repo/shared');

export default defineConfig({
  input: ['src/main.ts', 'src/common/heic-convert.worker.ts'],
  platform: 'node',
  // Compile workspace imports and the @/ alias. Node loads third-party packages.
  external: (id) => packages.some((name) => id === name || id.startsWith(`${name}/`)),
  output: {
    dir: 'build',
    // The integration fixture and HEIC worker rely on stable paths under build/.
    preserveModules: true,
    preserveModulesRoot: 'src',
    keepNames: true,
    sourcemap: process.env.NODE_ENV !== 'production',
  },
});
