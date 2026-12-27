import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
assert(image, 'Usage: node scripts/smoke-image.mjs <local-image>');
const project = 'stowfinch-smoke-' + randomUUID();
const env = {
  ...process.env,
  COMPOSE_PROGRESS: 'quiet',
  SMOKE_IMAGE: image,
  DATABASE_URL: 'postgresql://postgres:pass123@db:5432/db',
  JWT_SECRET: randomBytes(48).toString('base64'),
  CORS_ORIGINS: '',
  TRUSTED_PROXY_IP: '',
  STOWFINCH_UID: '1000',
  STOWFINCH_GID: '1000',
};

function docker(...args) {
  return execFileSync('docker', args, { env, encoding: 'utf8', timeout: 120_000 }).trim();
}

function compose(...args) {
  const files = ['compose.yml', 'compose.dev.yml', 'compose.smoke.yml'].flatMap((file) => ['-f', file]);
  return docker('compose', '--env-file', '.env.example', '-p', project, ...files, ...args);
}

const imageId = docker('image', 'inspect', '--format', '{{.Id}}', image);
let origin;
async function start() {
  compose('up', '--no-build', '-d', '--force-recreate', 'app');
  assert.equal(docker('inspect', '--format', '{{.Image}}', compose('ps', '-aq', 'app')), imageId);
  origin = 'http://' + compose('port', 'app', '3100');
  for (let i = 0; i < 60; i++) {
    const response = await fetch(origin + '/api/server/state', { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (response?.ok) return;
    await delay(500);
  }
  throw new Error('Production container did not become ready');
}

async function request(path, { status = 200, body, token } = {}) {
  const form = body instanceof FormData;
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && !form && { 'Content-Type': 'application/json' }),
    },
    body: form ? body : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, status, path + ' returned HTTP ' + response.status);
  return response;
}

async function json(path, options) {
  return (await request(path, options)).json();
}

const credentials = { email: 'owner@example.test', password: 'Test-password1' };
const owner = { ...credentials, name: 'Owner', serverName: 'Smoke' };
async function login() {
  const auth = await json('/api/auth/login', { body: credentials });
  assert.equal(auth.user.role, 'owner');
  assert.ok(auth.accessToken);
  return auth.accessToken;
}

async function smoke() {
  console.log('Checking migration, clean setup and Expo bundles');
  await start();
  const sql = 'SELECT EXISTS (SELECT FROM _prisma_migrations WHERE finished_at IS NOT NULL), count(*) FROM "User"';
  assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'db', '-Atc', sql), 't|0');
  assert.equal((await request('/', { status: 302 })).headers.get('location'), '/setup');
  const page = await (await request('/setup')).text();
  assert.match(page, /name="stowfinch-home" content="unconfigured"/);
  const bundles = [...page.matchAll(/<script[^>]+src="(\/_expo\/static\/[^"]+\.js)"/g)];
  assert.ok(bundles.length, 'Missing Expo scripts');
  for (const [, path] of bundles) {
    const script = await request(path);
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.ok((await script.arrayBuffer()).byteLength);
  }

  console.log('Checking non-root runtime and media tools');
  compose(
    'exec',
    '-T',
    'app',
    'sh',
    '-ec',
    `
    test "$(id -u)" = 1000
    test "$(stat -c %u node_modules/.pnpm)" = 0
    test ! -L apps/core/node_modules/@repo/shared
    test -s apps/core/build/common/heic-convert.worker.js
    node -e "require('./apps/core/node_modules/heic-convert')"
    test -x apps/core/node_modules/.bin/prisma
    for tool in gcc make pnpm ssh rsync; do if command -v "$tool"; then exit 1; fi; done
    for pkg in rolldown typescript vitest expo; do test ! -e "apps/core/node_modules/$pkg"; done
    ffmpeg -version && ffprobe -version && exiftool -ver
  `
  );

  console.log('Checking owner login, file upload and Gallery thumbnail');
  await request('/api/setup', { status: 201, body: owner });
  const token = await login();
  const [shelf] = await json('/api/shelves', { token });
  assert.equal(shelf.personal, true);
  const file = new FormData();
  file.set('shelfId', shelf.id);
  file.set('name', 'smoke.txt');
  file.set('newPath', '');
  file.set('file', new Blob(['Stowfinch']), 'smoke.txt');
  await request('/api/files', { status: 201, body: file, token });
  const download = '/api/files/download?' + new URLSearchParams({ shelfId: shelf.id, fileUri: 'smoke.txt' });
  const readFile = async (token) => (await request(download, { token })).text();
  assert.equal(await readFile(token), 'Stowfinch');

  const png = readFileSync('apps/native/src/assets/images/icon.png');
  const photo = new FormData();
  photo.set('file', new Blob([png], { type: 'image/png' }), 'smoke.png');
  const { id } = await json('/api/gallery/photo', { status: 201, body: photo, token });
  const media = '/api/gallery/photo/' + id;
  const thumbnail = await request(media + '/thumbnail', { token });
  assert.equal(thumbnail.headers.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(await thumbnail.arrayBuffer()).readUInt16BE(), 0xffd8);

  console.log('Recreating the container with the same database and volumes');
  await start();
  assert.equal((await request('/setup', { status: 302 })).headers.get('location'), '/');
  assert.equal((await json('/api/setup', { status: 409, body: owner })).message, 'setup.alreadyConfigured');
  const fresh = await login();
  await request('/connections/smoke');
  await request('/shelf/' + shelf.id);
  assert.equal(await readFile(fresh), 'Stowfinch');
  const original = await request(media + '/file', { token: fresh });
  assert.ok(png.equals(Buffer.from(await original.arrayBuffer())), 'Gallery original changed');

  console.log('Checking failure with the wrong mount owner');
  env.STOWFINCH_UID = env.STOWFINCH_GID = '12345';
  compose('up', '--no-build', '--force-recreate', '-d', 'app');
  const container = compose('ps', '-aq', 'app');
  assert.equal(docker('wait', container), '1');
  const logs = compose('logs', '--no-color', 'app');
  assert.match(logs, /FILES_PATH.*STOWFINCH_UID.*STOWFINCH_GID/);
  assert.doesNotMatch(logs, /\/data\/files/);
}

assert.equal(docker('image', 'inspect', '--format', '{{.Config.User}}', image), '1000:1000');
try {
  compose('up', '--wait', 'db');
  // Only this one-off volume initializer runs as root. The app always starts with Compose's restrictions.
  const init = ['--user', '0:0', '--cap-add', 'CHOWN', '--entrypoint', 'chown'];
  compose(
    'run',
    '--rm',
    '--no-deps',
    '-T',
    ...init,
    'app',
    '1000:1000',
    '/data/files',
    '/data/storage',
    '/data/appdata'
  );
  await smoke();
} catch (error) {
  console.error(compose('logs', '--tail', '30', 'app'));
  throw error;
} finally {
  compose('down', '--volumes', '--timeout', '5');
}
console.log('Production image smoke test passed', imageId);
