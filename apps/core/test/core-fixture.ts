import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, vi } from 'vitest';
import type { PrismaService } from '../src/common/prisma.service';

const sharedDir = fileURLToPath(new URL('../../shared', import.meta.url));

// Load the core build so Nest gets the same decorator metadata and provider identities as production.
export function importBuilt<T>(path: string): Promise<T> {
  return import(fileURLToPath(new URL(`../build/${path}.js`, import.meta.url)));
}

export type RequestOptions = {
  token?: string;
  method?: string;
  body?: object;
  headers?: Record<string, string>;
  redirect?: RequestRedirect;
};

export function httpRequest(url: string, { token, method, body, headers, redirect }: RequestOptions) {
  const multipart = body instanceof FormData;
  return fetch(url, {
    method,
    redirect,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: multipart ? body : JSON.stringify(body),
  });
}

export async function expectStatus(status: number, pending: Promise<Response>) {
  const response = await pending;
  expect(response.status, response.url).toBe(status);
  return response;
}

export async function setupOwner(apiUrl: string): Promise<string> {
  const body = { email: 'owner@example.test', password: 'test-password', name: 'Owner', serverName: 'Test' };
  const response = await expectStatus(201, httpRequest(apiUrl + '/setup', { method: 'POST', body }));
  return (await response.json()).accessToken;
}

export async function setupTransferGroups(
  { app, prisma }: { app: INestApplication; prisma: PrismaService },
  groupIds: string[]
) {
  const url = (await app.getUrl()) + '/api';
  const owner = await setupOwner(url);
  const credentials = { email: 'member@example.test', password: 'test-password' };
  const created = await expectStatus(
    201,
    httpRequest(url + '/users', {
      token: owner,
      method: 'POST',
      body: { ...credentials, name: 'Member', groupId: 'personal-member' },
    })
  );
  const userId: string = (await created.json()).id;
  const login = await expectStatus(200, httpRequest(url + '/auth/login', { method: 'POST', body: credentials }));
  const token: string = (await login.json()).accessToken;
  const { id: ownerId } = await prisma.user.findFirstOrThrow({ where: { role: 'owner' } });
  for (const id of groupIds) {
    await prisma.group.create({
      data: { id, ownerId, name: id, members: { create: { userId, access: 'edit' } } },
    });
  }
  const access = (groupId: string, value: 'read' | 'edit') =>
    prisma.groupMember.update({ where: { groupId_userId: { groupId, userId } }, data: { access: value } });
  return { url, owner, userId, token, access };
}

export function coreFixture() {
  let tempDir: string | undefined;
  let container: StartedPostgreSqlContainer | undefined;
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await prisma?.$disconnect();
      } finally {
        try {
          await container?.stop();
        } finally {
          vi.unstubAllEnvs();
          if (tempDir) await rm(tempDir, { recursive: true, force: true });
        }
      }
    }
  }, 60_000);

  return async function startCore({
    http = false,
    prepare,
  }: { http?: boolean; prepare?: (dir: string) => Promise<void> } = {}) {
    tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-test-'));
    await prepare?.(tempDir);
    // The test cleanup container has Docker socket access.
    vi.stubEnv(
      'RYUK_CONTAINER_IMAGE',
      'testcontainers/ryuk:0.14.0@sha256:7c1a8a9a47c780ed0f983770a662f80deb115d95cce3e2daa3d12115b8cd28f0'
    );
    container = await new PostgreSqlContainer(
      'postgres:16@sha256:ecbbbb0453093dc78b6b392958709fe7a7c631c1e860f0123ef4938c2c5246ea'
    )
      .withDatabase('spacesilo_test')
      .withUsername('test')
      .withPassword('test')
      .start();
    vi.stubEnv('DATABASE_URL', container.getConnectionUri());
    vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
    vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
    vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
    vi.stubEnv('JWT_SECRET', '  test-jwt-secret-that-is-at-least-32-chars  ');

    execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: sharedDir,
      stdio: 'inherit',
    });

    const { AppModule } = await importBuilt<typeof import('../src/app.module')>('app.module');
    const { PrismaService } = await importBuilt<typeof import('../src/common/prisma.service')>('common/prisma.service');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const db = app.get<PrismaService>(PrismaService);
    prisma = db;
    if (http) {
      const { configureApp } = await importBuilt<typeof import('../src/common/configure-app')>('common/configure-app');
      configureApp(app);
      await app.listen(0, '127.0.0.1');
    } else {
      await app.init();
    }
    return { app, prisma: db, tempDir };
  };
}
