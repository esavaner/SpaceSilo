import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { validate } from 'class-validator';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDir = dirname(fileURLToPath(import.meta.url));
const sharedDir = resolve(testDir, '../../shared');
const buildDir = resolve(testDir, '../build');
let container: StartedPostgreSqlContainer | undefined;
let app: INestApplication | undefined;
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let tempDir: string | undefined;
let baseUrl: string;
let ownerEmail: string;

const request = (path: string, options: RequestInit = {}) =>
  fetch(`${baseUrl}${path}`, {
    redirect: 'manual',
    ...options,
  });

const htmlHeaders = { Accept: 'text/html' };
const jsonHeaders = { 'Content-Type': 'application/json' };

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-setup-'));
  const webDist = join(tempDir, 'web');
  await mkdir(join(webDist, '_expo/static'), { recursive: true });
  await Promise.all([
    writeFile(join(webDist, 'index.html'), '<html><head><title>Home</title></head><body>home</body></html>'),
    writeFile(join(webDist, 'setup.html'), '<html><head><title>Setup</title></head><body>setup</body></html>'),
    writeFile(join(webDist, 'login.html'), '<html><head><title>Login</title></head><body>login</body></html>'),
    writeFile(join(webDist, '+not-found.html'), '<html><head></head><body>missing</body></html>'),
    writeFile(join(webDist, '_expo/static/app.js'), 'console.log("asset")'),
  ]);

  container = await new PostgreSqlContainer('postgres:16')
    .withDatabase('spacesilo_setup_test')
    .withUsername('test')
    .withPassword('test')
    .start();
  vi.stubEnv('DATABASE_URL', container.getConnectionUri());
  vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
  vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
  vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
  vi.stubEnv('WEB_DIST_PATH', webDist);
  vi.stubEnv('JWT_SECRET', 'test-jwt-secret-that-is-at-least-32-chars');

  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: sharedDir,
    env: process.env,
    stdio: 'inherit',
  });

  const { AppModule }: typeof import('../src/app.module') = await import(join(buildDir, 'app.module.js'));
  const { configureApp }: typeof import('../src/common/configure-app') = await import(
    join(buildDir, 'common/configure-app.js')
  );
  const { PrismaService }: typeof import('../src/common/prisma.service') = await import(
    join(buildDir, 'common/prisma.service.js')
  );
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  prisma = app.get(PrismaService);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
}, 120_000);

afterAll(async () => {
  try {
    await app?.close();
    await prisma?.$disconnect();
  } finally {
    try {
      await container?.stop();
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }
}, 60_000);

describe('first-run setup', () => {
  it('requires a nonblank server name in the setup contract', async () => {
    const { SetupRequest } = await import('@repo/shared/server');
    const dto = Object.assign(new SetupRequest(), {
      email: 'owner@example.test',
      password: 'test-password',
      serverName: '   ',
    });

    const errors = await validate(dto);
    expect(errors).toEqual(expect.arrayContaining([expect.objectContaining({ property: 'serverName' })]));
  });

  it('redirects page requests and injects the unconfigured marker without a status endpoint', async () => {
    const home = await request('/', { headers: htmlHeaders });
    expect(home.status).toBe(302);
    expect(home.headers.get('location')).toBe('/setup');

    const setup = await request('/setup', { headers: htmlHeaders });
    expect(setup.status).toBe(200);
    expect(setup.headers.get('cache-control')).toBe('no-cache');
    expect(await setup.text()).toContain('<meta name="spacesilo-home" content="unconfigured">');

    expect((await request('/api/setup/status')).status).toBe(404);
  });

  it('gates login, removes public registration, and rejects a cross-site setup request', async () => {
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ email: 'owner@example.test', password: 'test-password' }),
    });
    expect(login.status).toBe(409);
    expect(await login.json()).toMatchObject({ message: 'setup.required' });

    const publicRegistration = await request('/api/auth/register', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        email: 'other@example.test',
        password: 'test-password',
        groupId: 'other',
      }),
    });
    expect(publicRegistration.status).toBe(404);

    const crossSite = await request('/api/setup', {
      method: 'POST',
      headers: { ...jsonHeaders, Origin: 'https://evil.example' },
      body: JSON.stringify({
        email: 'owner@example.test',
        password: 'test-password',
        serverName: 'Family SpaceSilo',
      }),
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toMatchObject({ message: 'setup.originNotAllowed' });
  });

  it('rolls back a failed setup transaction and cleans its group directory', async () => {
    if (!prisma || !tempDir) throw new Error('Test services were not initialized');
    await prisma.user.create({
      data: {
        email: 'duplicate@example.test',
        password: 'not-used',
        role: 'user',
      },
    });

    const failed = await request('/api/setup', {
      method: 'POST',
      headers: { ...jsonHeaders, Origin: baseUrl },
      body: JSON.stringify({
        email: 'duplicate@example.test',
        password: 'test-password',
        serverName: 'Family SpaceSilo',
      }),
    });
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ message: 'api.auth.userAlreadyExists' });
    expect(await prisma.instanceSettings.findUnique({ where: { id: 1 } })).toMatchObject({ state: 'unconfigured' });
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.group.count()).toBe(0);
    const filesRoot = join(tempDir, 'files');
    expect(await readdir(filesRoot).catch(() => [])).toEqual([]);
  });

  it('allows exactly one concurrent owner setup and returns a usable session', async () => {
    if (!prisma || !tempDir) throw new Error('Test services were not initialized');
    const setupBody = (email: string) => ({
      method: 'POST',
      headers: { ...jsonHeaders, Origin: baseUrl },
      body: JSON.stringify({
        email,
        password: 'test-password',
        name: 'Owner',
        serverName: '  Family SpaceSilo  ',
      }),
    });
    const responses = await Promise.all([
      request('/api/setup', setupBody('owner@example.test')),
      request('/api/setup', setupBody('racer@example.test')),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const success = responses.find((response) => response.status === 201);
    if (!success) throw new Error('No setup request succeeded');
    ownerEmail =
      responses[0]?.status === 201 ? 'owner@example.test' : 'racer@example.test';
    const auth = (await success.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; role: string };
    };
    expect(auth.user.role).toBe('owner');
    expect(auth).not.toHaveProperty('password');

    const current = await request(`/api/users/${auth.user.id}`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    expect(current.status).toBe(200);
    expect(await prisma.user.count({ where: { role: 'owner' } })).toBe(1);
    expect(await prisma.group.count()).toBe(1);
    expect(await prisma.session.count()).toBe(1);
    expect((await prisma.instanceSettings.findUnique({ where: { id: 1 } }))?.serverName).toBe('Family SpaceSilo');
    expect(await readdir(join(tempDir, 'files'))).toHaveLength(1);

    const serverState = await request('/api/server/state');
    expect(serverState.status).toBe(200);
    expect(await serverState.json()).toEqual({ disabled: false, serverName: 'Family SpaceSilo' });
  });

  it('allows the owner to read and update server settings while rejecting admins and users', async () => {
    if (!prisma) throw new Error('Test services were not initialized');

    const ownerLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ email: ownerEmail, password: 'test-password' }),
    });
    expect(ownerLogin.status).toBe(200);
    const owner = (await ownerLogin.json()) as { accessToken: string };

    const createUser = async (email: string, role: 'admin' | 'user') => {
      const response = await request('/api/users', {
        method: 'POST',
        headers: {
          ...jsonHeaders,
          Authorization: `Bearer ${owner.accessToken}`,
        },
        body: JSON.stringify({ email, password: 'test-password', role }),
      });
      expect(response.status).toBe(201);
      const login = await request('/api/auth/login', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ email, password: 'test-password' }),
      });
      expect(login.status).toBe(200);
      return (await login.json()) as { accessToken: string };
    };

    const admin = await createUser('admin@example.test', 'admin');
    const user = await createUser('user@example.test', 'user');

    const initial = await request('/api/settings', {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
    });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      maxUploadSize: 10737418240,
      serverName: 'Family SpaceSilo',
    });

    const updated = await request('/api/settings', {
      method: 'PATCH',
      headers: {
        ...jsonHeaders,
        Authorization: `Bearer ${owner.accessToken}`,
      },
      body: JSON.stringify({ maxUploadSize: 1048576, serverName: '  Shared Silo  ' }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ maxUploadSize: 1048576, serverName: 'Shared Silo' });
    const persisted = await prisma.instanceSettings.findUnique({ where: { id: 1 } });
    expect(persisted?.maxUploadSize).toBe(1048576n);
    expect(persisted?.serverName).toBe('Shared Silo');

    const ownerRead = await request('/api/settings', {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
    });
    expect(ownerRead.status).toBe(200);
    expect(await ownerRead.json()).toEqual({ maxUploadSize: 1048576, serverName: 'Shared Silo' });

    for (const rejected of [admin, user]) {
      expect(
        (
          await request('/api/settings', {
            headers: { Authorization: `Bearer ${rejected.accessToken}` },
          })
        ).status
      ).toBe(403);
      expect(
        (
          await request('/api/settings', {
            method: 'PATCH',
            headers: {
              ...jsonHeaders,
              Authorization: `Bearer ${rejected.accessToken}`,
            },
            body: JSON.stringify({ maxUploadSize: 2097152, serverName: 'Unauthorized rename' }),
          })
        ).status
      ).toBe(403);
    }

    for (const maxUploadSize of [0, 9007199254740992]) {
      const invalid = await request('/api/settings', {
        method: 'PATCH',
        headers: {
          ...jsonHeaders,
          Authorization: `Bearer ${owner.accessToken}`,
        },
        body: JSON.stringify({ maxUploadSize }),
      });
      expect(invalid.status).toBe(400);
    }

    const blankName = await request('/api/settings', {
      method: 'PATCH',
      headers: {
        ...jsonHeaders,
        Authorization: `Bearer ${owner.accessToken}`,
      },
      body: JSON.stringify({ maxUploadSize: 1048576, serverName: '   ' }),
    });
    expect(blankName.status).toBe(400);

    const restored = await request('/api/settings', {
      method: 'PATCH',
      headers: {
        ...jsonHeaders,
        Authorization: `Bearer ${owner.accessToken}`,
      },
      body: JSON.stringify({ maxUploadSize: 10737418240 }),
    });
    expect(restored.status).toBe(200);
  });

  it('rejects later setup and serves configured pages and assets safely', async () => {
    const second = await request('/api/setup', {
      method: 'POST',
      headers: { ...jsonHeaders, Origin: baseUrl },
      body: JSON.stringify({
        email: 'later@example.test',
        password: 'test-password',
        serverName: 'Another SpaceSilo',
      }),
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ message: 'setup.alreadyConfigured' });

    const setupPage = await request('/setup', { headers: htmlHeaders });
    expect(setupPage.status).toBe(302);
    expect(setupPage.headers.get('location')).toBe('/');
    const home = await request('/', { headers: htmlHeaders });
    expect(home.status).toBe(200);
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(await home.text()).toContain('<meta name="spacesilo-home" content="configured">');

    const asset = await request('/_expo/static/app.js');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toContain('console.log');

    const api404 = await request('/api/unknown');
    expect(api404.status).toBe(404);
    expect(api404.headers.get('content-type')).toContain('application/json');
    expect(await api404.text()).not.toContain('<html');

    const traversal = await request('/%2e%2e%2fsecret.txt', { headers: htmlHeaders });
    expect(traversal.status).toBe(404);
  });

  it('rate limits setup writes', async () => {
    const attempt = () =>
      request('/api/setup', {
        method: 'POST',
        headers: { ...jsonHeaders, Origin: baseUrl },
        body: JSON.stringify({
          email: 'limited@example.test',
          password: 'test-password',
          serverName: 'Limited SpaceSilo',
        }),
      });

    for (let index = 0; index < 5; index += 1) expect((await attempt()).status).toBe(409);
    const throttled = await attempt();
    expect(throttled.status).toBe(429);
    expect(await throttled.json()).toMatchObject({ message: 'api.common.tooManyRequests' });
  });

});
