import 'reflect-metadata';
import { JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import { transferChunkSize, type TransferEntry } from '@repo/shared/common';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, vi } from 'vitest';

export type CoreFixture = Awaited<ReturnType<ReturnType<typeof coreFixture>>>;

const sharedDir = fileURLToPath(new URL('../../shared', import.meta.url));

export function prismaCli(...args: string[]) {
  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), ...args], {
    cwd: sharedDir,
    encoding: 'utf8',
  });
}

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
  const raw = body instanceof FormData || body instanceof Blob;
  return fetch(url, {
    method,
    redirect,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body && !raw ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: raw ? body : JSON.stringify(body),
  });
}

export function uploadForm(
  name: string,
  contents: string | Uint8Array,
  fields: Record<string, string | undefined> = {},
  type = 'application/octet-stream'
) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(key, value);
  }
  const data = typeof contents === 'string' ? contents : new Uint8Array(contents);
  form.append('file', new Blob([data], { type }), name);
  return form;
}

export async function expectStatus(status: number, pending: Promise<Response>) {
  const response = await pending;
  expect(response.status, response.url).toBe(status);
  return response;
}

export async function setupOwner(apiUrl: string): Promise<string> {
  const body = { email: 'owner@example.test', password: 'Test-password1', name: 'Owner', serverName: 'Test' };
  const response = await expectStatus(201, httpRequest(apiUrl + '/setup', { method: 'POST', body }));
  return (await response.json()).accessToken;
}

export async function setupAccounts(url: string, account: 'member' | 'admin') {
  const owner = await setupOwner(url);
  const credentials = { email: account + '@example.test', password: 'Test-password1' };
  const profile = account === 'admin' ? { role: 'admin' } : { name: 'Member' };
  const created = await expectStatus(
    201,
    httpRequest(url + '/users', {
      token: owner,
      method: 'POST',
      body: { ...credentials, ...profile, groupId: 'personal-' + account },
    })
  );
  const userId: string = (await created.json()).id;
  const login = await expectStatus(200, httpRequest(url + '/auth/login', { method: 'POST', body: credentials }));
  const token: string = (await login.json()).accessToken;
  return { owner, userId, token };
}

export async function setupDevice({ app, prisma }: CoreFixture) {
  const {
    id: userId,
    email,
    role,
  } = await prisma.user.create({
    data: { email: 'device-user@example.test', password: 'unused', role: 'user', name: 'Device User' },
  });
  const { id: personalGroupId } = await prisma.group.create({
    data: { name: 'Personal', ownerId: userId, personal: true },
  });
  const { id: sid } = await prisma.session.create({
    data: { userId, tokenHash: 'unused', expiresAt: new Date(Date.now() + 30 * 60_000) },
  });
  const token = app.get(JwtService).sign({ sub: userId, email, role, sid, typ: 'access' });
  return { userId, personalGroupId, token };
}

export async function setupTransferGroups({ apiUrl: url, prisma }: CoreFixture, groupIds: string[]) {
  const { owner, userId, token } = await setupAccounts(url, 'member');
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

export async function setupTransfer(fixture: CoreFixture, resource: 'files' | 'gallery', groups: string[]) {
  const team = await setupTransferGroups(fixture, groups);
  const { url, token } = team;
  const request = (step: string, body: object, status = 201, kind = resource, actor = token) =>
    expectStatus(status, httpRequest(url + '/' + kind + '/transfer/' + step, { token: actor, method: 'POST', body }));
  const post = async (...args: Parameters<typeof request>) => (await request(...args)).json();

  function write(id: string, path: string, offset: number, body: BodyInit, status = 201) {
    const params = new URLSearchParams({ id, path, offset: String(offset) });
    return expectStatus(
      status,
      fetch(url + '/files/transfer/write?' + params, {
        method: 'POST',
        body,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      })
    );
  }
  async function relay(id: string, entries: TransferEntry[], read: (path: string, offset: number) => object) {
    for (const { path, sha256, size } of entries) {
      let { offset } = await post('prepare', { id, path, sha256, size }, 201, 'files');
      while (offset < size) {
        const bytes = await (await request('read', read(path, offset))).arrayBuffer();
        expect(bytes.byteLength).toBeGreaterThan(0);
        expect(bytes.byteLength).toBeLessThanOrEqual(transferChunkSize);
        const result = await (await write(id, path, offset, bytes)).json();
        expect(result.offset).toBe(offset + bytes.byteLength);
        offset = result.offset;
      }
    }
  }
  return { ...team, post, write, relay };
}

export type TransferFixture = Awaited<ReturnType<typeof setupTransfer>>;

export function coreFixture() {
  const cleanup = new AsyncDisposableStack();
  afterAll(() => cleanup.disposeAsync(), 60_000);

  return async function startCore(prepare?: (dir: string) => Promise<void>) {
    const { path: tempDir } = cleanup.use(await mkdtempDisposable(join(tmpdir(), 'spacesilo-test-')));
    cleanup.defer(() => {
      vi.unstubAllEnvs();
    });
    vi.stubEnv('TRUSTED_PROXY_IP', '');
    await prepare?.(tempDir);
    // The test cleanup container has Docker socket access.
    vi.stubEnv(
      'RYUK_CONTAINER_IMAGE',
      'testcontainers/ryuk:0.14.0@sha256:7c1a8a9a47c780ed0f983770a662f80deb115d95cce3e2daa3d12115b8cd28f0'
    );
    const container = await new PostgreSqlContainer(
      'postgres:16@sha256:ecbbbb0453093dc78b6b392958709fe7a7c631c1e860f0123ef4938c2c5246ea'
    )
      .withDatabase('spacesilo_test')
      .withUsername('test')
      .withPassword('test')
      .start();
    cleanup.defer(async () => {
      await container.stop();
    });
    vi.stubEnv('DATABASE_URL', container.getConnectionUri());
    vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
    vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
    vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
    vi.stubEnv('JWT_SECRET', '  test-jwt-secret-that-is-at-least-32-chars  ');

    prismaCli('migrate', 'deploy');

    const { AppModule } = await importBuilt<typeof import('../src/app.module')>('app.module');
    const { PrismaService } = await importBuilt<typeof import('../src/common/prisma.service')>('common/prisma.service');
    const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const prisma = app.get(PrismaService);
    cleanup.defer(() => prisma.$disconnect());
    cleanup.defer(() => app.close());
    const { configureApp } = await importBuilt<typeof import('../src/common/configure-app')>('common/configure-app');
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();
    return { app, prisma, tempDir, baseUrl, apiUrl: baseUrl + '/api' };
  };
}
