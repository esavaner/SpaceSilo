import fs, { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { mediaFileVersion } from '#build/common/media-assets';
import {
  type CoreFixture,
  startCore,
  expectJson,
  expectStatus,
  httpRequest,
  setupTransferShelves,
  uploadForm,
  sha256,
} from '../fixtures/core';

const shelfId = 'trips';
const origin = 'http://localhost:8081';
let team: Awaited<ReturnType<typeof setupTransferShelves>>;
let db: CoreFixture['prisma'];
let root: string;
let storage: string;
let albumId: string;
let outsideId: string;
let guestNumber = 0;
const mediaIds: string[] = [];
const files = Array.from({ length: 5 }, (_, i) => ({ kind: 'file', target: 'draft' + i + '.txt' }));

async function addPhoto(shelfId: string, name: string, content: Buffer, versioned = false) {
  const path = shelfId + '/' + name;
  const original = join(storage, shelfId, name);
  mkdirSync(join(storage, shelfId), { recursive: true });
  writeFileSync(original, content);
  const hash = sha256(content);
  const fileVersion = versioned ? mediaFileVersion(fs.statSync(original, { bigint: true })) : undefined;
  const media = await db.media.create({
    data: {
      shelfId,
      ownerId: team.userId,
      path,
      stemKey: name,
      hash,
      files: { create: { path, originalName: name, hash, size: content.length, displayable: true, fileVersion } },
    },
  });
  return { id: media.id, hash, original };
}

beforeAll(async () => {
  const fixture = await startCore(async () => {
    vi.stubEnv('CORS_ORIGINS', origin);
    vi.stubEnv('WEB_DIST_PATH', '');
    vi.stubEnv('TRUSTED_PROXY_IP', '127.0.0.1');
  });
  db = fixture.prisma;
  team = await setupTransferShelves(fixture, [shelfId, 'other']);
  root = join(fixture.tempDir, 'files', shelfId);
  storage = join(fixture.tempDir, 'storage');
  for (let i = 0; i < 5; i++) {
    const name = 'photo' + i + '.jpg';
    mediaIds.push((await addPhoto(shelfId, name, Buffer.from(name))).id);
  }
  outsideId = (await addPhoto('other', 'photo5.jpg', Buffer.from('photo5.jpg'))).id;
  const album = await db.album.create({
    data: { name: 'Travel/2026', ownerId: team.userId, shelfId, media: { connect: { id: mediaIds[0] } } },
  });
  albumId = album.id;
}, 120_000);

beforeEach(async () => {
  guestNumber++;
  await db.shareLink.deleteMany();
  fs.rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'public', 'child'), { recursive: true });
  writeFileSync(join(root, 'public', 'child', 'demo.html'), '<script>private</script>');
  mkdirSync(join(root, 'folder'));
  writeFileSync(join(root, 'folder', 'note.txt'), 'folder note');
  writeFileSync(join(root, 'private.txt'), 'secret');
  for (const file of files) writeFileSync(join(root, file.target), file.target);
});

const manage = (method: string, path = '', body?: object, token = team.token) =>
  httpRequest(team.url + '/shares' + path, { method, token, body });
const defaults = { items: [{ kind: 'folder', target: 'public' }], shelfId };
const create = (items: object[], status = 201, settings = {}) =>
  expectStatus(status, manage('POST', '', { shelfId, items, ...settings }));

async function createLink(items: object[] = defaults.items, settings = {}) {
  const { path } = await (await create(items, 201, settings)).json();
  expect(path).toMatch(/^\/share#[\w-]+\.[\w-]{43}$/);
  const [id, secret] = path.split('#')[1].split('.');
  const guest = team.url + '/guest/' + id;
  const client = { origin, 'X-Forwarded-For': '192.0.2.' + guestNumber };
  return {
    id,
    path,
    open: (password?: string, key = secret) =>
      httpRequest(guest + '/open', { method: 'POST', headers: client, body: { secret: key, password } }),
    get: (cookie: string, suffix = '', headers = {}) =>
      httpRequest(guest + suffix, { headers: { ...client, cookie, ...headers } }),
  };
}

function grant(response: Response) {
  expect(response.headers.get('access-control-allow-origin')).toBe(origin);
  expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toMatch(/Max-Age=600; Path=\/api\/guest\/.+; .*HttpOnly; SameSite=Strict/);
  return cookie.split(';')[0];
}

async function open(items: object[]) {
  const link = await createLink(items);
  const response = await expectStatus(200, link.open());
  const cookie = grant(response);
  const get = (suffix: string, status = 200, headers = {}) => expectStatus(status, link.get(cookie, suffix, headers));
  return { id: link.id, get, page: await response.json() };
}

async function zip(response: Response) {
  expect(response.headers.get('content-type')).toContain('application/zip');
  expect(response.headers.get('content-disposition')).toContain('attachment');
  return unzipSync(new Uint8Array(await response.arrayBuffer()));
}

it('allows credentialed guest requests only from configured Expo origins', async () => {
  for (const testOrigin of [origin, 'https://other.invalid']) {
    const result = await httpRequest(team.url + '/guest/example/open', {
      method: 'OPTIONS',
      headers: {
        origin: testOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(result.headers.get('access-control-allow-credentials')).toBe(testOrigin === origin ? 'true' : null);
  }
  expect(
    (await httpRequest(team.url + '/shares', { headers: { origin }, token: team.token })).headers.has(
      'access-control-allow-credentials'
    )
  ).toBe(false);
});

it('limits management to the creator with current edit access and rechecks access on guest requests', async () => {
  const link = await createLink(defaults.items, { password: 'a secret' });
  const stored = await db.shareLink.findUniqueOrThrow({ where: { id: link.id } });
  expect(stored.passwordHash).toMatch(/^\$2/);
  await expectStatus(401, link.get(''));
  await expectStatus(401, link.open());
  await expectStatus(401, link.open('wrong'));
  const opened = await expectStatus(200, link.open('a secret'));
  const cookie = grant(opened);
  expect(await opened.json()).toMatchObject({ name: 'public', items: [{ item: 'child', preview: 'folder' }] });
  const list = await expectJson(200, manage('GET'));
  expect(list[0]).toMatchObject({
    id: link.id,
    passwordProtected: true,
    views: 1,
    itemCount: 1,
    itemKinds: ['folder'],
    items: [{ name: 'public', kind: 'folder' }],
  });
  expect(JSON.stringify(list)).not.toContain(stored.passwordHash);
  expect(await (await manage('POST', '/' + link.id + '/copy')).json()).toEqual({ path: link.path });
  await expectStatus(404, manage('DELETE', '/' + link.id, undefined, team.owner));
  const other = await createLink();
  await expectStatus(401, other.get(cookie));
  {
    using _clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    await expectStatus(401, link.get(cookie));
  }
  await expectStatus(401, link.get('', '/archive'));
  const update = { revision: 0, password: 'updated password' };
  await expectStatus(404, manage('PATCH', '/' + link.id, update, team.owner));
  await team.access(shelfId, 'read');
  try {
    await expectStatus(403, manage('POST', '', defaults));
    expect(await (await manage('GET')).json()).toEqual([]);
    await expectStatus(404, manage('POST', '/' + link.id + '/copy'));
    await expectStatus(404, manage('DELETE', '/' + link.id));
    await expectStatus(404, manage('PATCH', '/' + link.id, update));
    await expectStatus(404, link.get(cookie, '/preview?item=child/demo.html'));
    await expectStatus(404, link.get(cookie, '/archive'));
  } finally {
    await team.access(shelfId, 'edit');
  }
  await expectStatus(204, manage('PATCH', '/' + link.id, update));
  await expectStatus(404, manage('PATCH', '/' + link.id, update));
  await expectStatus(404, link.get(cookie, '/download?item=child/demo.html'));
  const renewed = grant(await expectStatus(200, link.open('updated password')));
  await expectStatus(200, link.get(renewed, '/download?item=child/demo.html'));
  await expectStatus(204, manage('DELETE', '/' + link.id));
  await expectStatus(404, link.get(renewed));
  await expectStatus(404, link.get(renewed, '/archive'));
});

it('contains folder paths and separates safe inline previews from original downloads', async () => {
  const link = await createLink();
  const cookie = grant(await expectStatus(200, link.open()));
  expect(await expectJson(200, link.get(cookie, '?item=child&skip=0'))).toMatchObject({
    items: [{ item: 'child/demo.html', preview: 'text' }],
  });
  const preview = await expectStatus(200, link.get(cookie, '/preview?item=child/demo.html'));
  expect(preview.headers.get('content-type')).toContain('text/plain');
  expect(preview.headers.get('cache-control')).toContain('no-store');
  expect(preview.headers.get('x-content-type-options')).toBe('nosniff');
  writeFileSync(join(root, 'public', 'new.txt'), 'a'.repeat(100_000));
  const text = await expectStatus(200, link.get(cookie, '/preview?item=new.txt'));
  expect(text.headers.get('x-preview-truncated')).toBe('true');
  expect((await text.text()).length).toBe(65_536);
  writeFileSync(join(root, 'public', 'new.zip'), 'unrenderable');
  await expectStatus(404, link.get(cookie, '/preview?item=new.zip'));
  writeFileSync(join(root, 'public', 'clip.mp4#1.svg'), 'document');
  await expectStatus(404, link.get(cookie, '/preview?item=clip.mp4%231.svg'));
  await expectStatus(200, link.get(cookie, '/download?item=child/demo.html'));
  await expectStatus(200, link.get(cookie, '/download/?item=child/demo.html'));
  for (const uri of ['../private.txt', '/private.txt', '..\\private.txt', '%2e%2e/private.txt']) {
    expect([400, 404]).toContain((await link.get(cookie, '/preview?item=' + encodeURIComponent(uri))).status);
  }
  fs.linkSync(join(root, 'private.txt'), join(root, 'public', 'alias.txt'));
  await expectStatus(400, link.get(cookie, '/preview?item=alias.txt'));
  fs.unlinkSync(join(root, 'public', 'alias.txt'));
  const file = await open([{ kind: 'file', target: 'public/child/demo.html' }]);
  await file.get('/download?item=private.txt', 404);
  const download = await file.get('/download', 206, { Range: 'bytes=0-2' });
  expect(download.headers.get('content-disposition')).toContain('attachment');
  expect(await download.text()).toBe('<sc');
  renameSync(join(root, 'public'), join(root, 'moved'));
  mkdirSync(join(root, 'public'));
  await expectStatus(404, link.get(cookie));
});

it('rejects expired links, disabled creators and invalid targets', async () => {
  await create(defaults.items, 400, { expiresAt: new Date(0).toISOString() });
  await create(defaults.items, 400, { password: ' ' });
  await create([{ kind: 'folder', target: 'private.txt' }], 404);
  const link = await createLink(defaults.items, { expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await expectStatus(404, link.open(undefined, 'x'.repeat(43)));
  const cookie = grant(await expectStatus(200, link.open()));
  const where = { id: team.userId };
  await db.user.update({ where, data: { disabledAt: new Date() } });
  try {
    await expectStatus(404, link.get(cookie));
  } finally {
    await db.user.update({ where, data: { disabledAt: null } });
  }
  await db.shareLink.update({ where: { id: link.id }, data: { expiresAt: new Date(0) } });
  await expectStatus(404, link.get(cookie));
  await expectStatus(404, manage('POST', '/' + link.id + '/copy'));
});

it('serves Gallery previews, enforcing live album membership and Trash on every request', async () => {
  const content = await sharp({ create: { width: 800, height: 600, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const { id, hash, original } = await addPhoto(shelfId, 'test.png', content, true);
  const album = await db.album.create({
    data: { ownerId: team.userId, shelfId, name: 'Test album', media: { connect: { id } } },
  });
  const photo = await open([{ kind: 'media', target: id }]);
  const collection = await open([{ kind: 'album', target: album.id }]);
  const thumbnail = (status = 200) => collection.get('/thumbnail?item=' + id, status);
  const preview = (status = 200) => collection.get('/preview?item=' + id, status);
  const tile = await thumbnail();
  expect(tile.headers.get('content-type')).toBe('image/jpeg');
  expect(await sharp(Buffer.from(await tile.arrayBuffer())).metadata()).toMatchObject({ width: 384, height: 288 });
  const image = await photo.get('/preview');
  expect(image.headers.get('content-type')).toBe('image/jpeg');
  await preview();
  const where = { mediaId: id };
  await db.mediaFile.updateMany({ where, data: { available: false } });
  await photo.get('/download', 404);
  await thumbnail(404);
  await db.mediaFile.updateMany({ where, data: { available: true, role: 'sidecar:xmp' } });
  await preview(404);
  await db.mediaFile.updateMany({ where, data: { role: 'main' } });
  await preview();
  const thumb = 'thumbnails/other/2026/01/' + hash.slice(0, 16) + '.jpg';
  const appData = join(storage, '..', 'appdata');
  mkdirSync(join(appData, 'thumbnails/other/2026/01'), { recursive: true });
  fs.copyFileSync(original, join(appData, thumb));
  await db.media.update({ where: { id }, data: { thumbnailPath: thumb } });
  await thumbnail(404);
  await db.media.update({ where: { id }, data: { thumbnailPath: null } });
  await db.album.update({ where: { id: album.id }, data: { media: { set: [] } } });
  await preview(404);
  await thumbnail(404);
  await db.media.update({ where: { id }, data: { deletedAt: new Date() } });
  await photo.get('/preview', 404);
  await db.media.update({ where: { id }, data: { deletedAt: null, albums: { connect: { id: album.id } } } });
  await preview();
  renameSync(original, original + '.old');
  writeFileSync(original, Buffer.alloc(content.length));
  await collection.get('/download?item=' + id, 404);
  await collection.get('/archive', 404);
  fs.unlinkSync(original);
  renameSync(original + '.old', original);
  await preview();
});

it('throttles repeated public opens', async () => {
  const link = await createLink([{ kind: 'file', target: 'private.txt' }]);
  for (let i = 0; i < 10; i++) await expectStatus(200, link.open());
  await expectStatus(429, link.open());
});

it('rejects the entire selection if an entry changed while the share dialog was open', async () => {
  const target = 'pending.txt';
  writeFileSync(join(root, target), 'selected');
  const entries = await expectJson(
    201,
    httpRequest(team.url + '/files/all', { method: 'POST', token: team.token, body: { items: [{ shelfId }] } })
  );
  const version = (path: string) => entries.find(({ uri }: { uri: string }) => uri === path).version;
  const file = { kind: 'file', target, version: version(target) };
  const folder = { kind: 'folder', target: 'folder', version: version('folder') };
  const photo = await expectStatus(200, httpRequest(team.url + '/gallery/photo/' + mediaIds[0], { token: team.token }));
  const media = { kind: 'media', target: mediaIds[0], version: (await photo.json()).version };
  await create([file, folder, media]);
  const count = await db.shareLink.count();
  writeFileSync(join(root, target), 'replacement');
  const stale = await create([folder, file], 409);
  expect(await stale.json()).toMatchObject({ message: 'api.share.changed' });
  await create([{ ...folder, version: file.version }], 409);
  await create([{ ...media, version: new Date(0).toISOString() }], 409);
  expect(await db.shareLink.count()).toBe(count);
});

it('creates one link for five files and never resolves unselected siblings or replacements', async () => {
  const { page, get, id } = await open(files);
  expect(page).not.toHaveProperty('permission');
  const contents = await zip(await get('/archive'));
  expect(Object.keys(contents)).toEqual(files.map((item) => item.target));
  expect(strFromU8(contents['draft4.txt'])).toBe('draft4.txt');
  expect(page.items.map((row: { name: string }) => row.name)).toEqual(files.map((item) => item.target));
  expect(await db.shareLink.count({ where: { id, views: 1 } })).toBe(1);
  expect(await (await get('/preview?item=2')).text()).toBe('draft2.txt');
  expect(await (await get('/download?item=4')).text()).toBe('draft4.txt');
  for (const item of ['private.txt', '0/private.txt', '5', '00', '-1', '']) await get('/download?item=' + item, 404);
  renameSync(join(root, files[0].target), join(root, 'moved.txt'));
  writeFileSync(join(root, files[0].target), 'different file');
  await get('/download?item=0', 404);
  expect(await zip(await get('/archive'))).not.toHaveProperty(['draft0.txt']);
  const remaining = await (await get('')).json();
  expect(remaining.items.map((entry: { item: string }) => entry.item)).toEqual(['1', '2', '3', '4']);
  await expectStatus(204, manage('DELETE', '/' + id));
  await get('/preview?item=2', 404);
});

it('checks all five media against the same shelf, then skips trashed items without shifting keys', async () => {
  const items = mediaIds.map((target) => ({ kind: 'media', target }));
  const count = await db.shareLink.count();
  await create([...items, { kind: 'media', target: outsideId }], 404);
  await create([], 400);
  await create([items[0], items[0]], 400);
  await create([{ kind: 'file', target: '/private.txt' }], 400);
  expect(await db.shareLink.count()).toBe(count);
  const { page, get } = await open(items);
  expect(page.items).toHaveLength(5);
  expect(page.items[0].kind).toBe('media');
  expect(await (await get('/download?item=3')).text()).toBe('photo3.jpg');
  await get('/download?item=' + outsideId, 404);
  const where = { id: mediaIds[3] };
  await db.media.update({ where, data: { deletedAt: new Date() } });
  onTestFinished(async () => {
    await db.media.update({ where, data: { deletedAt: null } });
  });
  await get('/download?item=3', 404);
  expect(Object.keys(await zip(await get('/archive')))).toEqual([
    'photo0.jpg',
    'photo1.jpg',
    'photo2.jpg',
    'photo4.jpg',
  ]);
  expect((await (await get('')).json()).items).toHaveLength(4);
  expect(await (await get('/download?item=4')).text()).toBe('photo4.jpg');
});

it('keeps children inside the chosen folder even with a valid grant', async () => {
  const folder = await open([{ kind: 'folder', target: 'folder' }, files[1]]);
  expect((await (await folder.get('?item=0')).json()).items[0].item).toBe('0/note.txt');
  expect(await (await folder.get('/preview?item=0/note.txt')).text()).toBe('folder note');
  await folder.get('/download?item=0/../private.txt', 400);
  await folder.get('/archive?item=0/..', 400);
  expect(Object.keys(await zip(await folder.get('/archive?item=0')))).toEqual(['note.txt']);
  // A folder includes future children. Its ZIP should walk it once even when browsing needs three pages.
  for (let i = 0; i < 200; i++) writeFileSync(join(root, 'folder', i + '.txt'), String(i));
  const page = await (await folder.get('?item=0')).json();
  expect(page.items).toHaveLength(100);
  expect(page.hasMore).toBe(true);
  using walks = vi.spyOn(fs.promises, 'opendir');
  const nested = await zip(await folder.get('/archive'));
  expect(walks).toHaveBeenCalledOnce();
  expect(Object.keys(nested)).toHaveLength(203);
  expect(Object.keys(nested)).toEqual(expect.arrayContaining(['folder/', 'folder/note.txt', 'draft1.txt']));
  expect(strFromU8(nested['folder/199.txt'])).toBe('199');
  expect(strFromU8(nested['folder/note.txt'])).toBe('folder note');
});

it('limits public albums to member photos and videos even when a standalone sidecar is indexed as main', async () => {
  const body = uploadForm('unpaired.jpg.xmp', 'private metadata', { shelfId });
  const { id } = await expectJson(
    201,
    httpRequest(team.url + '/gallery/photo', { method: 'POST', token: team.token, body })
  );
  await db.album.update({ where: { id: albumId }, data: { media: { connect: { id } } } });
  const album = await open([
    { kind: 'album', target: albumId },
    { kind: 'media', target: mediaIds[1] },
  ]);
  expect((await (await album.get('?item=0')).json()).items).toEqual([
    expect.objectContaining({ item: '0/' + mediaIds[0] }),
  ]);
  await album.get('/download?item=0/' + id, 404);
  await album.get('/preview?item=0/' + id, 404);
  await create([{ kind: 'media', target: id }], 404);
  await album.get('/download?item=0/' + mediaIds[1], 404);
  await album.get('/download?item=1/' + mediaIds[0], 404);
  await album.get('/download?item=0/' + mediaIds[0]);
  expect(Object.keys(await zip(await album.get('/archive')))).toEqual([
    'Travel_2026/',
    'Travel_2026/photo0.jpg',
    'photo1.jpg',
  ]);
});

it('checks content when an album original has no indexed file version', async () => {
  const album = await open([{ kind: 'album', target: albumId }]);
  const photo = join(storage, shelfId, 'photo0.jpg');
  const download = '/download?item=' + mediaIds[0];
  expect(await (await album.get(download)).text()).toBe('photo0.jpg');
  writeFileSync(photo, 'secret.jpg');
  try {
    await album.get(download, 404);
    await create([{ kind: 'media', target: mediaIds[0] }], 404);
  } finally {
    writeFileSync(photo, 'photo0.jpg');
  }
  expect(await (await album.get(download)).text()).toBe('photo0.jpg');
});

it('pages a large selection and stops copying when the last shared file disappears', async () => {
  mkdirSync(join(root, 'batch'));
  const items = Array.from({ length: 101 }, (_, i) => ({ kind: 'file', target: 'batch/' + i + '.txt' }));
  for (const { target } of items) writeFileSync(join(root, target), target);
  const { id, get, page } = await open(items);
  expect(page.hasMore).toBe(true);
  expect(Object.keys(await zip(await get('/archive')))).toHaveLength(101);
  expect(await (await get('/download?item=100')).text()).toBe('batch/100.txt');
  await get('/download?item=101', 404);
  expect(page.items).toHaveLength(100);
  expect(await (await get('?skip=100')).json()).toMatchObject({
    items: [{ item: '100', name: '100.txt' }],
    hasMore: false,
  });
  expect((await (await get('?skip=101')).json()).items).toEqual([]);
  const copy = () => manage('POST', '/' + id + '/copy');
  await expectStatus(201, copy());
  renameSync(join(root, 'batch'), join(root, 'moved-batch'));
  await expectStatus(404, copy());
  await get('', 404);
});

it('shows creators a sample of a mixed selection and keeps guest keys stable after replacements', async () => {
  const sample = files.slice(0, 4);
  const items = [...sample, { kind: 'media', target: mediaIds[2] }, files[4]];
  const { id, get, page } = await open(items);
  const [summary] = await expectJson(200, manage('GET'));
  expect(summary).toMatchObject({ id, itemCount: items.length });
  expect(summary.itemKinds.sort()).toEqual(['file', 'media']);
  expect(summary.items).toEqual(sample.map(({ kind, target }) => ({ kind, name: target })));
  expect(page.items).toHaveLength(items.length);
  writeFileSync(join(root, files[0].target), 'new private content');
  const photo = join(storage, shelfId, 'photo2.jpg');
  renameSync(photo, photo + '.old');
  onTestFinished(() => renameSync(photo + '.old', photo));
  writeFileSync(photo, 'different!');
  await get('/preview?item=0', 404);
  await get('/download?item=4', 404);
  const remaining = await (await get('')).json();
  expect(remaining.items.map((entry: { item: string }) => entry.item)).toEqual(['1', '2', '3', '5']);
  expect(Object.keys(await zip(await get('/archive')))).toEqual(files.slice(1).map((file) => file.target));
});

it('keeps duplicate names distinct without including unshared parent paths', async () => {
  mkdirSync(join(root, 'other'));
  writeFileSync(join(root, 'other', 'note.txt'), 'different note');
  const { get } = await open([
    { kind: 'file', target: 'folder/note.txt' },
    { kind: 'file', target: 'other/note.txt' },
  ]);
  const files = await zip(await get('/archive'));
  expect(Object.keys(files)).toEqual(['note.txt', 'note (1).txt']);
  expect(strFromU8(files['note (1).txt'])).toBe('different note');
});
