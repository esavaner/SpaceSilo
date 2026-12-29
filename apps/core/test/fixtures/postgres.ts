import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export function prismaCli(args: string[], env = process.env) {
  const sharedDir = join(import.meta.dirname, '../../../shared');
  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), ...args], {
    cwd: sharedDir,
    env,
  });
}

export default async function setup(project: TestProject) {
  // The test cleanup container has Docker socket access.
  process.env.RYUK_CONTAINER_IMAGE =
    'testcontainers/ryuk:0.14.0@sha256:7c1a8a9a47c780ed0f983770a662f80deb115d95cce3e2daa3d12115b8cd28f0';
  const container = await new PostgreSqlContainer(
    'postgres:16@sha256:ecbbbb0453093dc78b6b392958709fe7a7c631c1e860f0123ef4938c2c5246ea'
  )
    .withDatabase('stowfinch_test')
    // Each concurrent Core has its own connection pool.
    .withCommand(['postgres', '-c', 'max_connections=400'])
    .start();
  try {
    const url = container.getConnectionUri();
    prismaCli(['migrate', 'deploy'], { ...process.env, DATABASE_URL: url });
    project.provide('postgres', new URL('/postgres', url).href);
  } catch (error) {
    await container.stop();
    throw error;
  }
  return async () => {
    await container.stop();
  };
}
