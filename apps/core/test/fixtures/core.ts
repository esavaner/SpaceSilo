import 'reflect-metadata';
import { JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  buildQuery,
  transferChunkSize,
  type AuthResponse,
  type TransferAction,
  type TransferEntry,
} from '@repo/shared/common';
import { type Media, PrismaClient, type SetupRequest } from '@repo/shared/server';
import { hash, randomUUID } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, inject, vi } from 'vitest';
import { PrismaService } from '#build/common/prisma.service';
import { configureApp } from '#build/common/configure-app';

declare module 'vitest' {
  interface ProvidedContext {
    postgres: string;
  }
}

export function databaseClient(connectionString: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

// Each Core gets a private copy of the migrated database. The container owns cleanup.
export async function createDatabase() {
  const database = new URL(inject('postgres'));
  const admin = databaseClient(database.href);
  const name = randomUUID();
  try {
    await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '" TEMPLATE stowfinch_test');
    database.pathname = name;
    return database.href;
  } finally {
    await admin.$disconnect();
  }
}

export type CoreFixture = Awaited<ReturnType<typeof startCore>>;

export const sha256 = (content: string | Uint8Array) => hash('sha256', content);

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
  contents: string | Uint8Array | Blob,
  fields: Record<string, string | undefined> = {},
  type = 'application/octet-stream'
) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(key, value);
  }
  const data = contents instanceof Uint8Array ? new Uint8Array(contents) : contents;
  form.append('file', data instanceof Blob ? data : new Blob([data], { type }), name);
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

export const credentials = (name: string) => ({ email: name + '@example.test', password: 'Test-password1' });

export function setupOwner(
  apiUrl: string,
  body: SetupRequest = { ...credentials('owner'), name: 'Owner', serverName: 'Test' }
): Promise<AuthResponse> {
  return expectJson(201, httpRequest(apiUrl + '/setup', { method: 'POST', body }));
}

export async function createMember(url: string, owner: string, account: 'member' | 'admin'): Promise<AuthResponse> {
  const login = credentials(account);
  const profile = account === 'admin' ? { role: 'admin' } : { name: 'Member' };
  const body = { ...login, ...profile, shelfId: 'personal-' + account };
  await expectStatus(201, httpRequest(url + '/users', { token: owner, method: 'POST', body }));
  return expectJson(200, httpRequest(url + '/auth/login', { method: 'POST', body: login }));
}

export async function setupAccounts(url: string, account: 'member' | 'admin') {
  const { accessToken: owner, user } = await setupOwner(url);
  const member = await createMember(url, owner, account);
  return { owner, ownerId: user.id, userId: member.user.id, token: member.accessToken };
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
    return expectStatus(
      status,
      fetch(buildQuery(url + '/files/transfer/write', { id, path, offset }), {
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

export async function commitLocalGalleryTransfer(
  post: TransferFixture['post'],
  { id: mediaId, shelfId, updatedAt }: Pick<Media, 'id' | 'shelfId' | 'updatedAt'>,
  destinationShelfId: string,
  action: TransferAction
) {
  const { id, publicKey } = await post('start', { shelfId: destinationShelfId, action });
  const { ticket, ...manifest } = await post('snapshot', {
    id,
    publicKey,
    action,
    shelfId,
    destinationShelfId,
    mediaId,
    version: updatedAt.toISOString(),
  });
  const { signature } = await post('commit', { id, ...manifest, localShelfId: shelfId });
  return { id, ticket, signature };
}

const cleanup = new AsyncDisposableStack();
afterAll(() => cleanup.disposeAsync(), 60_000);

export async function startCore(prepare?: (dir: string) => Promise<void>) {
  cleanup.defer(() => {
    vi.unstubAllEnvs();
  });
  const lifetime = cleanup.use(new AsyncDisposableStack());
  const { path: tempDir } = lifetime.use(await mkdtempDisposable(join(tmpdir(), 'stowfinch-test-')));
  vi.stubEnv('TRUSTED_PROXY_IP', '');
  await prepare?.(tempDir);
  const database = await createDatabase();
  vi.stubEnv('DATABASE_URL', database);
  vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
  vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
  vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
  vi.stubEnv('JWT_SECRET', '  ' + randomUUID() + '  ');

  // AppModule reads the test environment on import. Use #build for production Nest metadata and provider identities.
  const { AppModule } = await import('#build/app.module');
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const prisma = app.get(PrismaService);
  lifetime.defer(() => prisma.$disconnect());
  lifetime.defer(() => app.close());
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();
  // Source-loss drills discard this fixture before starting a replacement.
  async function destroy() {
    await lifetime.disposeAsync();
    vi.stubEnv('JWT_SECRET', undefined);
    vi.stubEnv('DATABASE_URL', undefined);
    const admin = databaseClient(inject('postgres'));
    try {
      const name = new URL(database).pathname.slice(1);
      await admin.$executeRawUnsafe('DROP DATABASE "' + name + '"');
    } finally {
      await admin.$disconnect();
    }
  }
  return { app, prisma, tempDir, baseUrl, apiUrl: baseUrl + '/api', destroy };
}
