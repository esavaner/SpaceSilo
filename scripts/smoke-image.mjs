import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
assert(image, 'Usage: node scripts/smoke-image.mjs <local-image>');
const project = 'stowfinch-smoke-' + randomUUID();
const files = ['compose.yml', 'compose.dev.yml', 'compose.smoke.yml'].flatMap((file) => ['-f', file]);
const composeArgs = ['compose', '--env-file', '.env.example', '-p', project, ...files];
const env = {
  ...process.env,
  COMPOSE_PROGRESS: 'quiet',
  SMOKE_IMAGE: image,
  DATABASE_URL: 'postgresql://stowfinch:smoke@db:5432/db',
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
  return docker(...composeArgs, ...args);
}

function provision() {
  compose('up', '--wait', 'db');
  sql("CREATE ROLE stowfinch LOGIN PASSWORD 'smoke'; ALTER DATABASE db OWNER TO stowfinch");
  // Only this one-off volume initializer runs as root.
  const init = ['--user', '0:0', '--cap-add', 'CHOWN', '--entrypoint', 'chown'];
  const mounts = ['/data/files', '/data/storage', '/data/appdata'];
  compose('run', '--rm', '--no-deps', '-T', ...init, 'app', '1000:1000', ...mounts);
}

function sql(query) {
  return compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'db', '-Atc', query);
}

// Keep the two small fixture archives binary, including on Windows. No host files or live credentials.
function archive(args, input) {
  return execFileSync('docker', args, {
    env,
    input,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 120_000,
  });
}

function recoverInstance() {
  console.log('Stopping writes and capturing PostgreSQL and all three data volumes');
  const container = compose('ps', '-q', 'app');
  compose('stop', 'app');
  assert.equal(docker('inspect', '-f', '{{.State.Status}}', container), 'exited');
  const db = [...composeArgs, 'exec', '-T', 'db'];
  const dump = archive([...db, 'pg_dump', '-U', 'stowfinch', '-Fc', 'db']);
  const source = ['run', '--rm', '--network', 'none', '--read-only', '--volumes-from', container + ':ro'];
  const data = archive([
    ...source,
    '--entrypoint',
    'tar',
    imageId,
    '-C',
    '/data',
    '--format=posix',
    '-cf',
    '-',
    'files',
    'storage',
    'appdata',
  ]);

  console.log('Restoring into a fresh database and volumes with the same image and signing key');
  compose('down', '--volumes');
  provision();
  assert.equal(sql("SELECT to_regclass('_prisma_migrations') IS NULL"), 't');
  archive([...db, 'pg_restore', '-U', 'stowfinch', '-d', 'db', '--single-transaction', '--no-owner', '--no-acl'], dump);
  const tar = [...composeArgs, 'run', '--rm', '--no-deps', '-T', '--entrypoint', 'tar', 'app', '-C', '/data'];
  archive([...tar, '--keep-old-files', '--no-same-owner', '-xf', '-'], data);
  archive([...tar, '-df', '-'], data);
}

const imageId = docker('image', 'inspect', '--format', '{{.Id}}', image);
let origin;
async function start() {
  compose('up', '--no-build', '-d', '--force-recreate', 'app');
  assert.equal(docker('inspect', '--format', '{{.Image}}', compose('ps', '-aq', 'app')), imageId);
  origin = 'http://' + compose('port', 'app', '3100');
  for (let i = 0; i < 60; i++) {
    const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(4000) }).catch(() => null);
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

async function checkReadiness() {
  const container = compose('ps', '-q', 'app');
  const inspect = (field) => docker('inspect', '-f', '{{.State.' + field + '}}', container);
  const started = inspect('StartedAt');
  async function expectHealth(state) {
    const ready = state === 'healthy';
    const deadline = Date.now() + 45_000;
    while (inspect('Health.Status') !== state) {
      assert.ok(Date.now() < deadline, 'Docker never reported ' + state);
      await delay(500);
    }
    const body = await json('/api/health', { status: ready ? 200 : 503 });
    assert.deepEqual(body, { status: ready ? 'ok' : 'unavailable' });
  }

  console.log('Checking Docker and HTTP readiness across a PostgreSQL outage');
  await expectHealth('healthy');
  compose('stop', 'db');
  await expectHealth('unhealthy');
  compose('start', 'db');
  await expectHealth('healthy');
  assert.equal(inspect('StartedAt'), started, 'Core restarted during the outage');
}

const credentials = { email: 'owner@example.test', password: 'Test-password1' };
const owner = { ...credentials, name: 'Owner', serverName: 'Smoke' };
async function login(body = credentials, role = 'owner') {
  const auth = await json('/api/auth/login', { body });
  assert.equal(auth.user.role, role);
  assert.ok(auth.accessToken);
  return auth.accessToken;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function stagePhoneUpload(token) {
  const png = readFileSync('apps/native/src/assets/images/favicon.png');
  const component = { role: 'main', filename: 'partial.png', sha256: sha256(png), size: png.length };
  const path = '/api/gallery/device-media/upload';
  const { session } = await json(path, {
    token,
    status: 201,
    body: {
      installationId: 'smoke-phone',
      sourceId: 'camera',
      assetId: 'partial',
      clientUploadId: 'partial-upload',
      components: [component],
    },
  });
  const upload = path + '/' + session.id;
  const send = async (offset, bytes) => {
    const body = new FormData();
    body.set('offset', String(offset));
    body.set('chunk', new Blob([bytes]), 'chunk.bin');
    const result = await json(upload + '/chunks/' + session.components[0].id, { token, status: 201, body });
    assert.equal(result.bytesReceived, offset + bytes.length);
  };
  const split = Math.floor(png.length / 2);
  await send(0, png.subarray(0, split));
  return async () => {
    await send(split, png.subarray(split));
    const result = await json(upload + '/finalize', { token, status: 201, body: {} });
    assert.equal(result.outcome, 'committed');
    const original = await request('/api/gallery/photo/' + result.mediaId + '/file', { token });
    assert.equal(sha256(Buffer.from(await original.arrayBuffer())), component.sha256);
  };
}

async function prepareRecoveryChecks(token, shelfId, photoId, png) {
  const post = (path, body) => json(path, { status: 201, token, body });
  const reader = { email: 'reader@example.test', password: 'Test-password2' };
  const user = await post('/api/users', { ...reader, name: 'Reader', shelfId: 'personal-reader' });
  const shared = 'recovery';
  await post('/api/shelves', { id: shared, name: 'Shared', members: [{ userId: user.id, access: 'read' }] });
  const member = await login(reader, 'user');
  const [invite] = await json('/api/shelves/invites', { token: member });
  await request('/api/shelves/invites/' + invite.id + '/accept', { token: member, body: {} });
  const note = { shelfId: shared, content: 'Preserve this note' };
  const { id: noteId } = await post('/api/notes', note);

  // A phone backing up an existing original gets a receipt without sending the bytes again.
  const album = await post('/api/gallery/album', { name: 'Camera', shelfId });
  const installationId = 'smoke-phone';
  const asset = { sourceId: 'camera', assetId: 'smoke' };
  const component = { role: 'main', sha256: sha256(png) };
  const upload = await post('/api/gallery/device-media/upload', {
    ...asset,
    installationId,
    clientUploadId: 'smoke-upload',
    albumId: album.id,
    components: [{ ...component, filename: 'smoke.png', size: png.length }],
  });
  assert.equal(upload.mediaId, photoId);
  assert.ok(upload.receiptId);
  assert.equal(upload.placement, 'placed');

  return async (ownerToken) => {
    const token = await login(reader, 'user');
    assert.equal((await json('/api/notes/' + noteId, { token })).content, note.content);
    await request('/api/notes', { token, status: 403, body: note });
    const page = await json('/api/gallery?parentAlbumId=' + album.id, { token: ownerToken });
    assert.equal(page.items[0]?.id, photoId);
    const { results } = await json('/api/gallery/device-media/check', {
      status: 201,
      token: ownerToken,
      body: { installationId, assets: [{ ...asset, components: [component] }] },
    });
    assert.equal(results[0].status, 'on-server');
    assert.equal(results[0].mediaId, photoId);
    assert.equal(results[0].receiptId, upload.receiptId);
    assert.equal(results[0].verifiedComponents, 1);
  };
}

async function smoke() {
  console.log('Checking migration, clean setup and Expo bundles');
  await start();
  await checkReadiness();
  assert.equal(
    sql('SELECT EXISTS (SELECT FROM _prisma_migrations WHERE finished_at IS NOT NULL), count(*) FROM "User"'),
    't|0'
  );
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

  const verify = await prepareRecoveryChecks(token, shelf.id, id, png);
  const resumeUpload = await stagePhoneUpload(token);
  recoverInstance();
  for (const phase of ['restore', 'restart']) {
    console.log('Checking accounts, permissions, albums, receipts, notes and originals after ' + phase);
    await start();
    assert.equal((await request('/setup', { status: 302 })).headers.get('location'), '/');
    assert.equal((await json('/api/setup', { status: 409, body: owner })).message, 'setup.alreadyConfigured');
    await request('/api/users/me', { token });
    const fresh = await login();
    await verify(fresh);
    assert.equal(sha256(await readFile(fresh)), sha256('Stowfinch'));
    const original = await request(media + '/file', { token: fresh });
    assert.equal(sha256(Buffer.from(await original.arrayBuffer())), sha256(png));
    if (phase === 'restore') {
      console.log('Resuming a phone upload from restored staging bytes');
      await resumeUpload();
    }
  }
  await request('/connections/smoke');
  await request('/shelf/' + shelf.id);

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
  provision();
  await smoke();
} catch (error) {
  console.error(compose('logs', '--tail', '30', 'app'));
  throw error;
} finally {
  compose('down', '--volumes', '--timeout', '5');
}
console.log('Production image smoke test passed', imageId);
