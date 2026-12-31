import { mkdtempDisposableSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { validateEnvironment } from '../../src/common/env.validation';

export async function seedFiles(root: string, files: Record<string, string | Uint8Array>) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

export function storageFixture() {
  const { path: root, remove } = mkdtempDisposableSync(join(tmpdir(), 'stowfinch-storage-'));
  const files = join(root, 'files');
  const storage = join(root, 'storage');
  validateEnvironment({
    DATABASE_URL: 'unused',
    FILES_PATH: files,
    STORAGE_PATH: storage,
    APPDATA_PATH: join(root, 'app'),
    JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-chars',
  });
  return { root, files, storage, remove };
}
