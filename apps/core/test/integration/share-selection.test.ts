import { mkdirSync, promises as fs, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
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
let albumId: string;
let outsideId: string;
let guestNumber = 0;
const mediaIds: string[] = [];
const files = Array.from({ length: 5 }, (_, i) => ({ kind: 'file', target: 'draft' + i + '.txt' }));

beforeAll(async () => {
  vi.stubEnv('CORS_ORIGINS', origin);
  vi.stubEnv('WEB_DIST_PATH', '');
  const fixture = await startCore(async () => {
    vi.stubEnv('TRUSTED_PROXY_IP', '127.0.0.1');
  });
  db = fixture.prisma;
  team = await setupTransferShelves(fixture, [shelfId, 'other']);
  root = join(fixture.tempDir, 'files', shelfId);
  const album = await db.album.create({ data: { name: 'Travel/2026', ownerId: team.userId, shelfId } });
  albumId = album.id;
  for (let i = 0; i < 6; i++) {
    const shelf = i === 5 ? 'other' : shelfId;
    const name = 'photo' + i + '.jpg';
    const hash = sha256(name);
    mkdirSync(join(fixture.tempDir, 'storage', shelf), { recursive: true });
    writeFileSync(join(fixture.tempDir, 'storage', shelf, name), name);
    const media = await db.media.create({
      data: {
        shelfId: shelf,
        ownerId: team.userId,
        path: shelf + '/' + name,
        stemKey: name,
        hash,
        files: {
          create: { path: shelf + '/' + name, originalName: name, hash, size: name.length, displayable: true },
        },
        ...(i === 0 && { albums: { connect: { id: album.id } } }),
      },
    });
    if (i === 5) outsideId = media.id;
    else mediaIds.push(media.id);
  }
}, 120_000);

beforeEach(async () => {
  guestNumber++;
  await db.shareLink.deleteMany();
  await fs.rm(root, { recursive: true, force: true });
  mkdirSync(join(root, 'folder'), { recursive: true });
  writeFileSync(join(root, 'folder', 'note.txt'), 'folder note');
  writeFileSync(join(root, 'private.txt'), 'secret');
  for (const file of files) writeFileSync(join(root, file.target), file.target);
});

const create = (items: object[], status = 201) =>
  expectStatus(
    status,
    httpRequest(team.url + '/shares', {
      token: team.token,
      method: 'POST',
      body: { shelfId, items },
    })
  );

async function open(items: object[]) {
  const { path } = await (await create(items)).json();
  const [id, secret] = path.slice('/share#'.length).split('.');
  const guest = team.url + '/guest/' + id;
  const headers = { origin, 'X-Forwarded-For': '192.0.2.' + guestNumber };
  const response = await expectStatus(200, httpRequest(guest + '/open', { method: 'POST', headers, body: { secret } }));
  expect(response.headers.get('access-control-allow-origin')).toBe(origin);
  expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const get = (suffix: string, status = 200) =>
    expectStatus(status, httpRequest(guest + suffix, { headers: { ...headers, cookie } }));
  return { id, get, page: await response.json() };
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

it('lists a bounded sample of names with the total and all item kinds while guests see the full selection', async () => {
  const items = [...files, { kind: 'folder', target: 'folder' }];
  const { id, page } = await open(items);
  const summary = (await expectJson(200, httpRequest(team.url + '/shares', { token: team.token }))).find(
    (link: { id: string }) => link.id === id
  );
  expect(summary.itemCount).toBe(items.length);
  expect(summary.itemKinds.sort()).toEqual(['file', 'folder']);
  expect(summary.items).toEqual(items.slice(0, 4).map(({ kind, target }) => ({ kind, name: target })));
  expect(page.items).toHaveLength(items.length);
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
  expect((await (await get('')).json()).items.map((entry: { item: string }) => entry.item)).toEqual([
    '1',
    '2',
    '3',
    '4',
  ]);
  await expectStatus(204, httpRequest(team.url + '/shares/' + id, { token: team.token, method: 'DELETE' }));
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
  using walks = vi.spyOn(fs, 'opendir');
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
  const photo = join(root, '..', '..', 'storage', shelfId, 'photo0.jpg');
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
  const copy = () => httpRequest(team.url + '/shares/' + id + '/copy', { token: team.token, method: 'POST' });
  await expectStatus(201, copy());
  renameSync(join(root, 'batch'), join(root, 'moved-batch'));
  await expectStatus(404, copy());
  await get('', 404);
});

it('drops changed originals from a selection without changing the other item keys', async () => {
  const name = 'selected.txt';
  writeFileSync(join(root, name), 'selected');
  const { get } = await open([{ kind: 'file', target: name }, { kind: 'media', target: mediaIds[2] }, files[1]]);
  writeFileSync(join(root, name), 'new private content');
  const photo = join(root, '..', '..', 'storage', shelfId, 'photo2.jpg');
  renameSync(photo, photo + '.old');
  onTestFinished(() => renameSync(photo + '.old', photo));
  writeFileSync(photo, 'different!');
  await get('/preview?item=0', 404);
  await get('/download?item=1', 404);
  expect((await (await get('')).json()).items.map((entry: { item: string }) => entry.item)).toEqual(['2']);
  expect(Object.keys(await zip(await get('/archive')))).toEqual(['draft1.txt']);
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
