import { validate } from 'class-validator';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { coreFixture } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService;
let tempDir: string;
let baseUrl: string;
let ownerEmail: string;

const request = (
  path: string,
  {
    method,
    headers,
    token,
    json,
  }: { method?: string; headers?: Record<string, string>; token?: string; json?: object } = {}
) =>
  fetch(`${baseUrl}${path}`, {
    redirect: 'manual',
    method,
    headers: {
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: json ? JSON.stringify(json) : undefined,
  });

const htmlHeaders = { Accept: 'text/html' };
const credentials = (email: string) => ({ email, password: 'test-password' });
const setup = (email: string, serverName: string, origin = baseUrl) =>
  request('/api/setup', {
    method: 'POST',
    headers: { Origin: origin },
    json: { ...credentials(email), name: 'Owner', serverName },
  });

async function prepareWeb(dir: string) {
  const webDist = join(dir, 'web');
  await mkdir(join(webDist, '_expo/static'), { recursive: true });
  await Promise.all([
    writeFile(join(webDist, 'index.html'), '<html><head><title>Home</title></head><body>home</body></html>'),
    writeFile(join(webDist, 'setup.html'), '<html><head><title>Setup</title></head><body>setup</body></html>'),
    writeFile(join(webDist, 'login.html'), '<html><head><title>Login</title></head><body>login</body></html>'),
    writeFile(join(webDist, '+not-found.html'), '<html><head></head><body>missing</body></html>'),
    writeFile(join(webDist, '_expo/static/app.js'), 'console.log("asset")'),
  ]);
  vi.stubEnv('WEB_DIST_PATH', webDist);
}

beforeAll(async () => {
  const fixture = await startCore({ http: true, prepare: prepareWeb });
  ({ prisma, tempDir } = fixture);
  baseUrl = await fixture.app.getUrl();
}, 120_000);

async function login(email: string) {
  const response = await request('/api/auth/login', { method: 'POST', json: credentials(email) });
  expect(response.status).toBe(200);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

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
      json: credentials('owner@example.test'),
    });
    expect(login.status).toBe(409);
    expect(await login.json()).toMatchObject({ message: 'setup.required' });

    const publicRegistration = await request('/api/auth/register', {
      method: 'POST',
      json: { ...credentials('other@example.test'), groupId: 'other' },
    });
    expect(publicRegistration.status).toBe(404);

    const crossSite = await setup('owner@example.test', 'Family SpaceSilo', 'https://evil.example');
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toMatchObject({ message: 'setup.originNotAllowed' });
  });

  it('rolls back a failed setup transaction and cleans its group directory', async () => {
    await prisma.user.create({
      data: {
        email: 'duplicate@example.test',
        password: 'not-used',
        role: 'user',
      },
    });

    const failed = await setup('duplicate@example.test', 'Family SpaceSilo');
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ message: 'api.auth.userAlreadyExists' });
    expect(await prisma.instanceSettings.findUnique({ where: { id: 1 } })).toMatchObject({ state: 'unconfigured' });
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.group.count()).toBe(0);
    expect(await readdir(join(tempDir, 'files'))).toEqual([]);
  });

  it('allows exactly one concurrent owner setup and returns a usable session', async () => {
    const emails = ['owner@example.test', 'racer@example.test'];
    const responses = await Promise.all(emails.map((email) => setup(email, '  Family SpaceSilo  ')));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const winner = responses.findIndex((response) => response.status === 201);
    ownerEmail = emails[winner];
    const success = responses[winner];
    const auth = (await success.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; role: string };
    };
    expect(auth.user.role).toBe('owner');
    expect(auth).not.toHaveProperty('password');

    const current = await request(`/api/users/${auth.user.id}`, {
      token: auth.accessToken,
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
    const token = await login(ownerEmail);
    const settings = (json?: object, actor = token) =>
      request('/api/settings', { method: json ? 'PATCH' : 'GET', token: actor, json });

    const createUser = async (email: string, role: 'admin' | 'user') => {
      const response = await request('/api/users', {
        method: 'POST',
        token,
        json: { ...credentials(email), role },
      });
      expect(response.status).toBe(201);
      return login(email);
    };

    const admin = await createUser('admin@example.test', 'admin');
    const user = await createUser('user@example.test', 'user');

    const initial = await settings();
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      maxUploadSize: 10737418240,
      serverName: 'Family SpaceSilo',
    });

    const updated = await settings({ maxUploadSize: 1048576, serverName: '  Shared Silo  ' });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ maxUploadSize: 1048576, serverName: 'Shared Silo' });
    const persisted = await prisma.instanceSettings.findUnique({ where: { id: 1 } });
    expect(persisted?.maxUploadSize).toBe(1048576n);
    expect(persisted?.serverName).toBe('Shared Silo');

    const ownerRead = await settings();
    expect(ownerRead.status).toBe(200);
    expect(await ownerRead.json()).toEqual({ maxUploadSize: 1048576, serverName: 'Shared Silo' });

    for (const rejected of [admin, user]) {
      expect((await settings(undefined, rejected)).status).toBe(403);
      expect((await settings({ maxUploadSize: 2097152, serverName: 'Unauthorized rename' }, rejected)).status).toBe(
        403
      );
    }

    for (const maxUploadSize of [0, 9007199254740992]) {
      expect((await settings({ maxUploadSize })).status).toBe(400);
    }

    expect((await settings({ maxUploadSize: 1048576, serverName: '   ' })).status).toBe(400);
    expect((await settings({ maxUploadSize: 10737418240 })).status).toBe(200);
  });

  it('rejects later setup and serves configured pages and assets safely', async () => {
    const second = await setup('later@example.test', 'Another SpaceSilo');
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
    const attempt = () => setup('limited@example.test', 'Limited SpaceSilo');

    for (let index = 0; index < 5; index += 1) expect((await attempt()).status).toBe(409);
    const throttled = await attempt();
    expect(throttled.status).toBe(429);
    expect(await throttled.json()).toMatchObject({ message: 'api.common.tooManyRequests' });
  });
});
