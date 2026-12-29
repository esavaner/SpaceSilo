import 'reflect-metadata';
import { JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import { transferChunkSize, type AuthResponse, type TransferEntry, type UserResponse } from '@repo/shared/common';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, vi } from 'vitest';
import { PrismaService } from '#build/common/prisma.service';
import { configureApp } from '#build/common/configure-app';

export type CoreFixture = Awaited<ReturnType<typeof startCore>>;

export const sha256 = (content: string | Uint8Array) => hash('sha256', content);

export function prismaCli(args: string[], env = process.env) {
  const sharedDir = join(import.meta.dirname, '../../../shared');
  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), ...args], {
    cwd: sharedDir,
    env,
  });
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

export function changePhotos(
  url: string,
  token: string,
  action: 'trash' | 'restore' | 'purge',
  shelfId: string,
  ids: string[]
) {
  const trash = action === 'trash';
  const body = trash ? { photoIds: ids } : { kind: 'photo', shelfIds: [shelfId], action, ids };
  return httpRequest(url + (trash ? '/gallery/photo/trash' : '/trash'), { token, method: 'PATCH', body });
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

export async function expectJson(status: number, pending: Promise<Response>) {
  return (await expectStatus(status, pending)).json();
}

export function setupOwner(apiUrl: string): Promise<AuthResponse> {
  const body = { email: 'owner@example.test', password: 'Test-password1', name: 'Owner', serverName: 'Test' };
  return expectJson(201, httpRequest(apiUrl + '/setup', { method: 'POST', body }));
}

export async function setupAccounts(url: string, account: 'member' | 'admin') {
  const { accessToken: owner, user } = await setupOwner(url);
  const credentials = { email: account + '@example.test', password: 'Test-password1' };
  const profile = account === 'admin' ? { role: 'admin' } : { name: 'Member' };
  const body = { ...credentials, ...profile, shelfId: 'personal-' + account };
  const { id: userId }: UserResponse = await expectJson(
    201,
    httpRequest(url + '/users', { token: owner, method: 'POST', body })
  );
  const { accessToken: token }: AuthResponse = await expectJson(
    200,
    httpRequest(url + '/auth/login', { method: 'POST', body: credentials })
  );
  return { owner, ownerId: user.id, userId, token };
}

export async function setupDevice({ app, prisma }: CoreFixture) {
  const {
    id: userId,
    email,
    role,
  } = await prisma.user.create({
    data: { email: 'device-user@example.test', password: 'unused', role: 'user', name: 'Device User' },
  });
  const { id: personalShelfId } = await prisma.shelf.create({
    data: { name: 'Personal', ownerId: userId, personal: true },
  });
  const { id: sid } = await prisma.session.create({
    data: { userId, tokenHash: 'unused', expiresAt: new Date(Date.now() + 30 * 60_000) },
  });
  const token = app.get(JwtService).sign({ sub: userId, email, role, sid, typ: 'access' });
  return { userId, personalShelfId, token };
}

export async function setupTransferShelves({ apiUrl: url, prisma }: CoreFixture, shelfIds: string[]) {
  const { owner, ownerId, userId, token } = await setupAccounts(url, 'member');
  for (const id of shelfIds) {
    await prisma.shelf.create({
      data: { id, ownerId, name: id, members: { create: { userId, access: 'edit' } } },
    });
  }
  const access = (shelfId: string, value: 'read' | 'edit') =>
    prisma.shelfMember.update({ where: { shelfId_userId: { shelfId, userId } }, data: { access: value } });
  return { url, owner, userId, token, access };
}

export async function setupTransfer(fixture: CoreFixture, resource: 'files' | 'gallery', shelves: string[]) {
  const team = await setupTransferShelves(fixture, shelves);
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

const cleanup = new AsyncDisposableStack();
afterAll(() => cleanup.disposeAsync(), 60_000);

export async function startCore(prepare?: (dir: string) => Promise<void>) {
  const { path: tempDir } = cleanup.use(await mkdtempDisposable(join(tmpdir(), 'stowfinch-test-')));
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
    .withDatabase('stowfinch_test')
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

  prismaCli(['migrate', 'deploy']);

  // AppModule reads the test environment on import. Use #build for production Nest metadata and provider identities.
  const { AppModule } = await import('#build/app.module');
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const prisma = app.get(PrismaService);
  cleanup.defer(() => prisma.$disconnect());
  cleanup.defer(() => app.close());
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();
  return { app, prisma, tempDir, baseUrl, apiUrl: baseUrl + '/api' };
}
