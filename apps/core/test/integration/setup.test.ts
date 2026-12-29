import type { AuthResponse } from '@repo/shared/common';
import type { InstanceSettings } from '@repo/shared/server';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, rename, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsService } from '#build/services/settings.service';
import { startCore, expectJson, expectStatus, httpRequest, type RequestOptions } from '../fixtures/core';
import { prismaCli } from '../fixtures/postgres';

let prisma: import('../../src/common/prisma.service').PrismaService;
let tempDir: string;
let baseUrl: string;
let settingsService: SettingsService;
let initialSettings: InstanceSettings;

const request = (path: string, options: RequestOptions = {}) =>
  httpRequest(baseUrl + path, { ...options, redirect: 'manual' });

const htmlHeaders = { Accept: 'text/html' };
const credentials = (email: string) => ({ email, password: 'Test-password1' });
const shelfDirectories = async () => (await readdir(join(tempDir, 'files'))).filter((name) => name !== '_uploads');
const setup = (email: string, serverName: string, origin = baseUrl) =>
  request('/api/setup', {
    method: 'POST',
    headers: { Origin: origin },
    body: { ...credentials(email), name: 'Owner', serverName },
  });

async function prepareWeb(dir: string) {
  const webDist = join(dir, 'web');
  for (const folder of ['_expo/static', 'connections', 'shelf']) {
    await mkdir(join(webDist, folder), { recursive: true });
  }
  const page = (route: string, body: string) =>
    writeFile(join(webDist, route + '.html'), `<html><head></head><body>${body}</body></html>`);
  await Promise.all([
    page('index', 'home'),
    page('setup', 'setup<script id="_R_">abc</script>'),
    page('connections/index', 'connections'),
    page('connections/[serverId]', 'server'),
    page('shelf/[shelfId]', 'shelf'),
    page('+not-found', 'missing'),
    writeFile(join(webDist, '_expo/static/app.js'), 'console.log("asset")'),
    writeFile(join(webDist, '_expo/static/app.js.map'), '{}'),
    writeFile(join(webDist, '.settings.json'), '{}'),
    writeFile(join(webDist, 'font.ttf'), 'font'),
    writeFile(join(webDist, 'favicon.ico'), 'icon'),
  ]);
  vi.stubEnv('WEB_DIST_PATH', webDist);
  vi.stubEnv('TRUSTED_PROXY_IP', '127.0.0.1');
}

beforeAll(async () => {
  const fixture = await startCore(prepareWeb);
  ({ prisma, tempDir, baseUrl } = fixture);
  settingsService = fixture.app.get(SettingsService);
  initialSettings = await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });
}, 120_000);

// Reuse the disposable server, including its settings cache, across both setup states.
async function resetSetup() {
  for (const { id } of await prisma.shelf.findMany({ select: { id: true } })) {
    await rmdir(join(tempDir, 'files', id));
    await rmdir(join(tempDir, 'storage', id));
  }
  await prisma.shelf.deleteMany();
  await prisma.user.deleteMany();
  await prisma.instanceSettings.update({ where: { id: 1 }, data: initialSettings });
  await settingsService.onModuleInit();
}

async function login(email: string): Promise<string> {
  return (await expectJson(200, request('/api/auth/login', { method: 'POST', body: credentials(email) }))).accessToken;
}

it('keeps the deployed migration in sync with the Prisma schema', () => {
  prismaCli(['validate']);
  prismaCli(['migrate', 'diff', '--from-config-datasource', '--to-schema', 'src/prisma/schema.prisma', '--exit-code']);
}, 60_000);

describe('first-run setup', () => {
  beforeEach(resetSetup);

  it('reports readiness before owner setup and detects missing storage without recreating it', async () => {
    const health = () => request('/api/health');
    const ready = await expectStatus(200, health());
    expect(ready.headers.get('cache-control')).toBe('no-store');
    expect(await ready.json()).toEqual({ status: 'ok' });

    const files = join(tempDir, 'files');
    const moved = join(tempDir, 'offline');
    await rename(files, moved);
    try {
      await vi.waitFor(
        async () => {
          expect(await expectJson(503, health())).toEqual({ status: 'unavailable' });
        },
        { timeout: 3000 }
      );
      expect(await readdir(tempDir)).not.toContain('files');
    } finally {
      await rename(moved, files);
    }
    await vi.waitFor(
      async () => {
        expect(await expectJson(200, health())).toEqual({ status: 'ok' });
      },
      { timeout: 3000 }
    );
  });

  it('rejects a weak owner password before creating a user or storage', async () => {
    expect(
      await expectJson(
        400,
        request('/api/setup', {
          method: 'POST',
          headers: { 'X-Forwarded-For': '192.0.2.88' },
          body: { email: 'owner@example.test', serverName: 'Private', password: 'weak' },
        })
      )
    ).toMatchObject({ message: 'api.usersPasswordWeak' });
    expect(await prisma.user.count()).toBe(0);
    expect(await shelfDirectories()).toEqual([]);
  });

  it('uses the nearest forwarded address for rate limits behind the configured proxy', async () => {
    const attempt = (client: string, claimed: number) =>
      request('/api/auth/refresh', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `192.0.2.${claimed}, ${client}` },
        body: {},
      });
    for (let i = 1; i <= 10; i++) await expectStatus(400, attempt('198.51.100.1', i));
    await expectStatus(429, attempt('198.51.100.1', 11));
    await expectStatus(400, attempt('198.51.100.2', 12));
  });

  it('redirects page requests and injects the unconfigured marker without a status endpoint', async () => {
    for (const path of ['/', '/connections/saved', '/shelf/family']) {
      const page = await expectStatus(302, request(path, { headers: htmlHeaders }));
      expect(page.headers.get('location')).toBe('/setup');
    }

    const setup = await expectStatus(200, request('/setup', { headers: htmlHeaders }));
    expect(setup.headers.get('cache-control')).toBe('no-cache');
    const policy = setup.headers.get('content-security-policy');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("'unsafe-eval'");
    expect(policy).toContain(
      "script-src 'self' 'wasm-unsafe-eval' 'sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='"
    );
    await expectStatus(404, request('/setup.html'));
    expect(setup.headers.get('referrer-policy')).toBe('no-referrer');
    expect(setup.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await setup.text()).toContain('<meta name="stowfinch-home" content="unconfigured">');

    await expectStatus(404, request('/api/setup/status'));
    await expectStatus(404, request('/_expo/static/app.js.map'));
    await expectStatus(404, request('/.settings.json'));
    const font = await expectStatus(200, request('/font.ttf'));
    expect(font.headers.get('content-type')).toBe('font/ttf');
    expect((await request('/favicon.ico')).headers.get('content-type')).toBe('image/x-icon');
  });

  it('gates login, removes public registration, and rejects a cross-site setup request', async () => {
    expect(
      await expectJson(
        409,
        request('/api/auth/login', {
          method: 'POST',
          body: credentials('owner@example.test'),
        })
      )
    ).toMatchObject({ message: 'setup.required' });

    await expectStatus(
      404,
      request('/api/auth/register', {
        method: 'POST',
        body: { ...credentials('other@example.test'), shelfId: 'other' },
      })
    );

    await expectStatus(400, setup('owner@example.test', '   '));
    expect(
      await expectJson(403, setup('owner@example.test', 'Family Stowfinch', 'https://evil.example'))
    ).toMatchObject({ message: 'setup.originNotAllowed' });
  });

  it('rolls back a failed setup transaction and cleans its shelf directory', async () => {
    await prisma.user.create({
      data: {
        email: 'duplicate@example.test',
        password: 'not-used',
        role: 'user',
      },
    });

    expect(await expectJson(409, setup('duplicate@example.test', 'Family Stowfinch'))).toMatchObject({
      message: 'api.authUserAlreadyExists',
    });
    expect(await prisma.instanceSettings.findUnique({ where: { id: 1 } })).toMatchObject({
      state: 'unconfigured',
      serverName: 'Stowfinch',
    });
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.shelf.count()).toBe(0);
    expect(await shelfDirectories()).toEqual([]);
  });

  it('refuses to seed a development owner into a populated database', async () => {
    await prisma.user.create({ data: { email: 'seed-check@example.test', password: 'unused', role: 'user' } });
    const seed = join(import.meta.dirname, '../../../shared/src/prisma/seed.ts');
    const result = spawnSync(process.execPath, [seed], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Seed only a fresh, empty development database');
    expect(await prisma.instanceSettings.findUnique({ where: { id: 1 } })).toMatchObject({ state: 'unconfigured' });
    expect(await prisma.user.count({ where: { role: 'owner' } })).toBe(0);
  });

  it('allows exactly one concurrent owner setup and returns a usable session', async () => {
    const emails = ['owner@example.test', 'racer@example.test'];
    const responses = await Promise.all(emails.map((email) => setup(email, '  Family Stowfinch  ')));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const auth: AuthResponse = await responses.find((response) => response.status === 201)!.json();
    expect(auth.user.role).toBe('owner');
    expect(auth.user).not.toHaveProperty('password');

    await expectStatus(
      200,
      request(`/api/users/${auth.user.id}`, {
        token: auth.accessToken,
      })
    );
    expect(await prisma.user.count({ where: { role: 'owner' } })).toBe(1);
    expect(await prisma.shelf.count()).toBe(1);
    expect(await prisma.session.count()).toBe(1);
    expect((await prisma.instanceSettings.findUnique({ where: { id: 1 } }))?.serverName).toBe('Family Stowfinch');
    const shelf = await prisma.shelf.findFirstOrThrow({ where: { ownerId: auth.user.id, personal: true } });
    expect(await shelfDirectories()).toEqual([shelf.id]);
    expect(await expectJson(200, request('/api/shelves', { token: auth.accessToken }))).toMatchObject([
      { id: shelf.id, ownerId: auth.user.id, personal: true, access: 'owner', memberCount: 0 },
    ]);

    expect(auth.server).toEqual({ disabled: false, serverName: 'Family Stowfinch' });
    expect(await expectJson(200, request('/api/server/state'))).toEqual(auth.server);
  });
});

describe('configured server', () => {
  const ownerEmail = 'owner@example.test';

  beforeAll(async () => {
    await resetSetup();
    await expectStatus(201, setup(ownerEmail, 'Family Stowfinch'));
  });

  it('allows the owner to read and update server settings while rejecting admins and users', async () => {
    const token = await login(ownerEmail);
    const settings = (body?: object, actor = token) =>
      request('/api/settings', { method: body ? 'PATCH' : 'GET', token: actor, body });

    const createUser = async (email: string, role: 'admin' | 'user') => {
      await expectStatus(
        201,
        request('/api/users', {
          method: 'POST',
          token,
          body: { ...credentials(email), role },
        })
      );
      return login(email);
    };

    const admin = await createUser('admin@example.test', 'admin');
    const user = await createUser('user@example.test', 'user');

    const initial = await expectJson(200, settings());
    expect(initial).toEqual({
      maxUploadSize: 10737418240,
      serverName: 'Family Stowfinch',
      previewsEnabled: true,
      thumbnailMaxSize: 300,
      previewMaxSize: 1920,
    });
    const changes = {
      maxUploadSize: 1048576,
      serverName: 'Shared Stowfinch',
      previewsEnabled: false,
      thumbnailMaxSize: 180,
      previewMaxSize: 1440,
    };
    await expectStatus(400, settings({ ...changes, disabled: true }));
    await expectStatus(400, settings({ ...changes, previewMaxSize: 0 }));
    expect(await (await settings()).json()).toEqual(initial);
    expect(await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      ...initial,
      maxUploadSize: BigInt(initial.maxUploadSize),
    });

    const setDisabled = (disabled: boolean) =>
      expectStatus(200, request('/api/server/state', { method: 'PATCH', token, body: { disabled } }));
    await setDisabled(true);
    expect(await (await settings()).json()).toEqual(initial);
    expect(await expectJson(200, settings({ ...changes, serverName: '  Shared Stowfinch  ' }))).toEqual(changes);
    expect(await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      ...changes,
      disabled: true,
      maxUploadSize: BigInt(changes.maxUploadSize),
    });
    expect(await (await settings()).json()).toEqual(changes);
    expect(await (await request('/api/server/state')).json()).toEqual({
      disabled: true,
      serverName: changes.serverName,
    });
    await setDisabled(false);
    expect(await (await settings()).json()).toEqual(changes);
    await expectStatus(200, settings(initial));

    for (const rejected of [admin, user]) {
      await expectStatus(403, settings(undefined, rejected));
      expect(await expectJson(200, request('/api/gallery/stats', { token: rejected }))).not.toHaveProperty(
        'derivatives'
      );
      for (const [method, suffix] of [
        ['GET', '/jobs'],
        ['GET', '/has-previews'],
        ['POST', '/jobs'],
      ]) {
        await expectStatus(403, request('/api/settings/media' + suffix, { method, token: rejected }));
      }
      await expectStatus(
        403,
        settings({ ...initial, maxUploadSize: 2097152, serverName: 'Unauthorized rename' }, rejected)
      );
    }

    for (const maxUploadSize of [0, 9007199254740992]) {
      await expectStatus(400, settings({ ...initial, maxUploadSize }));
    }

    await expectStatus(400, settings({ ...initial, serverName: '   ' }));
    await expectStatus(400, settings({ maxUploadSize: 10737418240 }));
  });

  it('rejects later setup and serves configured pages and assets safely', async () => {
    expect(await expectJson(409, setup('later@example.test', 'Another Stowfinch'))).toMatchObject({
      message: 'setup.alreadyConfigured',
    });

    const setupPage = await expectStatus(302, request('/setup', { headers: htmlHeaders }));
    expect(setupPage.headers.get('location')).toBe('/');
    const home = await expectStatus(200, request('/', { headers: htmlHeaders }));
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(await home.text()).toContain('<meta name="stowfinch-home" content="configured">');

    const asset = await request('/_expo/static/app.js');
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toContain('console.log');

    const api404 = await expectStatus(404, request('/api/unknown'));
    expect(api404.headers.get('content-type')).toContain('application/json');
    expect(await api404.text()).not.toContain('<html');

    await expectStatus(404, request('/%2e%2e%2fsecret.txt', { headers: htmlHeaders }));
  });

  it.each([
    ['/connections/saved-1', 'server'],
    ['/shelf/family%20photos/?serverId=saved-1', 'shelf'],
  ])('serves the exported detail page for GET and HEAD %s', async (path, page) => {
    const get = await expectStatus(200, request(path, { headers: htmlHeaders }));
    expect(get.headers.get('cache-control')).toBe('no-cache');
    const html = await get.text();
    expect(html).toContain('<meta name="stowfinch-home" content="configured">');
    expect(html).toContain(`<body>${page}</body>`);

    const head = await expectStatus(200, request(path, { method: 'HEAD' }));
    expect(head.headers.get('content-type')).toContain('text/html');
    expect(await head.text()).toBe('');
  });

  it('prefers literal pages and limits detail routes to one safe page segment', async () => {
    for (const path of ['/connections', '/connections/index']) {
      const page = await expectStatus(200, request(path, { headers: htmlHeaders }));
      expect(await page.text()).toContain('<body>connections</body>');
    }

    for (const path of [
      '/unknown/id',
      '/shelf',
      '/shelf/a/b',
      '/connections/a%2Fb',
      '/shelf/%2Ehidden',
      '/shelf/bad%ZZ',
      '/connections/missing%2Ejs',
    ]) {
      const missing = await expectStatus(404, request(path, { headers: htmlHeaders }));
      expect(await missing.text()).toContain('<body>missing</body>');
    }
    const asset = await expectStatus(404, request('/connections/missing.js', { headers: htmlHeaders }));
    expect(await asset.text()).not.toContain('stowfinch-home');
    await expectStatus(404, request('/shelf/family', { headers: { Accept: 'application/json' } }));
    await expectStatus(401, request('/api/shelves/family', { headers: htmlHeaders }));
  });

  it('rate limits setup writes', async () => {
    const attempt = () =>
      request('/api/setup', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '192.0.2.89' },
        body: { ...credentials('limited@example.test'), serverName: 'Limited Stowfinch' },
      });

    for (let index = 0; index < 10; index += 1) await expectStatus(409, attempt());
    expect(await expectJson(429, attempt())).toMatchObject({ message: 'api.commonTooManyRequests' });
  });
});
