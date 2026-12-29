import fs from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mediaFileVersion } from '#build/common/media-assets';
import {
  type CoreFixture,
  startCore,
  expectJson,
  expectStatus,
  httpRequest,
  setupTransferShelves,
  sha256,
} from '../fixtures/core';

const shelfId = 'shared';
let db: CoreFixture['prisma'];
let team: Awaited<ReturnType<typeof setupTransferShelves>>;
let files: string;
let storage: string;
let guestNumber = 0;

beforeAll(async () => {
  const fixture = await startCore(async () => {
    vi.stubEnv('TRUSTED_PROXY_IP', '127.0.0.1');
  });
  db = fixture.prisma;
  team = await setupTransferShelves(fixture, [shelfId]);
  files = join(fixture.tempDir, 'files', shelfId);
  storage = join(fixture.tempDir, 'storage', shelfId);
  fs.mkdirSync(storage, { recursive: true });
}, 120_000);

beforeEach(async () => {
  guestNumber++;
  await db.shareLink.deleteMany();
  fs.rmSync(files, { recursive: true, force: true });
  fs.mkdirSync(join(files, 'public', 'child'), { recursive: true });
  fs.writeFileSync(join(files, 'public', 'child', 'demo.html'), '<script>private</script>');
  fs.writeFileSync(join(files, 'private.txt'), 'private');
});

const manage = (method: string, path = '', body?: object, token = team.token) =>
  httpRequest(team.url + '/shares' + path, { method, token, body });
const defaults = { items: [{ kind: 'folder', target: 'public' }], shelfId };
async function create(options: object = {}) {
  const { path } = await expectJson(201, manage('POST', '', { ...defaults, ...options }));
  expect(path).toMatch(/^\/share#[\w-]+\.[\w-]{43}$/);
  const [id, secret] = path.split('#')[1].split('.');
  const guest = team.url + '/guest/' + id;
  const client = { 'X-Forwarded-For': '192.0.2.' + guestNumber };
  return {
    id,
    path,
    open: (password?: string) =>
      httpRequest(guest + '/open', { method: 'POST', headers: client, body: { secret, password } }),
    get: (cookie: string, suffix = '', headers = {}) =>
      httpRequest(guest + suffix, { headers: { ...client, cookie, ...headers } }),
  };
}
function grant(response: Response) {
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toMatch(/Max-Age=600; Path=\/api\/guest\/.+; .*HttpOnly; SameSite=Strict/);
  return cookie.split(';')[0];
}

it('limits management to the creator with current edit access and rechecks access on guest requests', async () => {
  const link = await create({ password: 'a secret' });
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
  const other = await create();
  await expectStatus(401, other.get(cookie));
  {
    using _clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    await expectStatus(401, link.get(cookie));
  }
  await expectStatus(401, link.get('', '/archive'));
  const update = { revision: 0, password: 'updated password' };
  await expectStatus(404, manage('PATCH', '/' + link.id, update, team.owner));
  await team.access(shelfId, 'read');
  await expectStatus(403, manage('POST', '', defaults));
  expect(await (await manage('GET')).json()).toEqual([]);
  await expectStatus(404, manage('POST', '/' + link.id + '/copy'));
  await expectStatus(404, manage('DELETE', '/' + link.id));
  await expectStatus(404, manage('PATCH', '/' + link.id, update));
  await expectStatus(404, link.get(cookie, '/preview?item=child/demo.html'));
  await expectStatus(404, link.get(cookie, '/archive'));
  await team.access(shelfId, 'edit');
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
  const link = await create();
  const cookie = grant(await expectStatus(200, link.open()));
  expect(await expectJson(200, link.get(cookie, '?item=child&skip=0'))).toMatchObject({
    items: [{ item: 'child/demo.html', preview: 'text' }],
  });
  const preview = await expectStatus(200, link.get(cookie, '/preview?item=child/demo.html'));
  expect(preview.headers.get('content-type')).toContain('text/plain');
  expect(preview.headers.get('cache-control')).toContain('no-store');
  expect(preview.headers.get('x-content-type-options')).toBe('nosniff');
  fs.writeFileSync(join(files, 'public', 'new.txt'), 'a'.repeat(100_000));
  const text = await expectStatus(200, link.get(cookie, '/preview?item=new.txt'));
  expect(text.headers.get('x-preview-truncated')).toBe('true');
  expect((await text.text()).length).toBe(65_536);
  fs.writeFileSync(join(files, 'public', 'new.zip'), 'unrenderable');
  await expectStatus(404, link.get(cookie, '/preview?item=new.zip'));
  fs.writeFileSync(join(files, 'public', 'clip.mp4#1.svg'), 'document');
  await expectStatus(404, link.get(cookie, '/preview?item=clip.mp4%231.svg'));
  await expectStatus(200, link.get(cookie, '/download?item=child/demo.html'));
  await expectStatus(200, link.get(cookie, '/download/?item=child/demo.html'));
  for (const uri of ['../private.txt', '/private.txt', '..\\private.txt', '%2e%2e/private.txt']) {
    expect([400, 404]).toContain((await link.get(cookie, '/preview?item=' + encodeURIComponent(uri))).status);
  }
  fs.linkSync(join(files, 'private.txt'), join(files, 'public', 'alias.txt'));
  await expectStatus(400, link.get(cookie, '/preview?item=alias.txt'));
  fs.unlinkSync(join(files, 'public', 'alias.txt'));
  const file = await create({ items: [{ kind: 'file', target: 'public/child/demo.html' }] });
  const fileCookie = grant(await expectStatus(200, file.open()));
  await expectStatus(404, file.get(fileCookie, '/download?item=private.txt'));
  const download = await expectStatus(206, file.get(fileCookie, '/download', { Range: 'bytes=0-2' }));
  expect(download.headers.get('content-disposition')).toContain('attachment');
  expect(await download.text()).toBe('<sc');
  fs.renameSync(join(files, 'public'), join(files, 'moved'));
  fs.mkdirSync(join(files, 'public'));
  await expectStatus(404, link.get(cookie));
});

it('rejects expired links, disabled creators and invalid targets', async () => {
  await expectStatus(400, manage('POST', '', { ...defaults, expiresAt: new Date(0).toISOString() }));
  await expectStatus(400, manage('POST', '', { ...defaults, password: ' ' }));
  await expectStatus(404, manage('POST', '', { ...defaults, items: [{ kind: 'folder', target: 'private.txt' }] }));
  const link = await create({ expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await expectStatus(
    404,
    httpRequest(team.url + '/guest/' + link.id + '/open', {
      method: 'POST',
      body: { secret: 'x'.repeat(43) },
    })
  );
  const cookie = grant(await expectStatus(200, link.open()));
  const where = { id: team.userId };
  await db.user.update({ where, data: { disabledAt: new Date() } });
  await expectStatus(404, link.get(cookie));
  await db.user.update({ where, data: { disabledAt: null } });
  await db.shareLink.update({ where: { id: link.id }, data: { expiresAt: new Date(0) } });
  await expectStatus(404, link.get(cookie));
  await expectStatus(404, manage('POST', '/' + link.id + '/copy'));
});

it('serves Gallery previews, enforcing live album membership and Trash on every request', async () => {
  const ownerId = team.userId;
  await sharp({ create: { width: 800, height: 600, channels: 3, background: 'blue' } })
    .png()
    .toFile(join(storage, 'test.png'));
  const path = shelfId + '/test.png';
  const original = join(storage, 'test.png');
  const stats = fs.statSync(original, { bigint: true });
  const hash = sha256(fs.readFileSync(original));
  const media = await db.media.create({
    data: {
      ownerId,
      shelfId,
      path,
      stemKey: 'test',
      hash,
      files: {
        create: {
          path,
          originalName: 'test.png',
          size: stats.size,
          hash,
          fileVersion: mediaFileVersion(stats),
          displayable: true,
        },
      },
    },
  });
  const album = await db.album.create({
    data: { ownerId, shelfId, name: 'Test album', media: { connect: { id: media.id } } },
  });
  const photo = await create({ items: [{ kind: 'media', target: media.id }] });
  const collection = await create({ items: [{ kind: 'album', target: album.id }] });
  const cookie = grant(await expectStatus(200, photo.open()));
  const albumCookie = grant(await expectStatus(200, collection.open()));
  const thumbnail = () => collection.get(albumCookie, '/thumbnail?item=' + media.id);
  const tile = await expectStatus(200, thumbnail());
  expect(tile.headers.get('content-type')).toBe('image/jpeg');
  expect(await sharp(Buffer.from(await tile.arrayBuffer())).metadata()).toMatchObject({ width: 384, height: 288 });
  const image = await expectStatus(200, photo.get(cookie, '/preview'));
  expect(image.headers.get('content-type')).toBe('image/jpeg');
  const preview = () => collection.get(albumCookie, '/preview?item=' + media.id);
  await expectStatus(200, preview());
  const where = { mediaId: media.id };
  await db.mediaFile.updateMany({ where, data: { available: false } });
  await expectStatus(404, photo.get(cookie, '/download'));
  await expectStatus(404, thumbnail());
  await db.mediaFile.updateMany({ where, data: { available: true, role: 'sidecar:xmp' } });
  await expectStatus(404, preview());
  await db.mediaFile.updateMany({ where, data: { role: 'main' } });
  await expectStatus(200, preview());
  const thumb = 'thumbnails/other/2026/01/' + hash.slice(0, 16) + '.jpg';
  const appData = join(storage, '..', '..', 'appdata');
  fs.mkdirSync(join(appData, 'thumbnails/other/2026/01'), { recursive: true });
  fs.copyFileSync(original, join(appData, thumb));
  await db.media.update({ where: { id: media.id }, data: { thumbnailPath: thumb } });
  await expectStatus(404, thumbnail());
  await db.media.update({ where: { id: media.id }, data: { thumbnailPath: null } });
  await db.album.update({ where: { id: album.id }, data: { media: { set: [] } } });
  await expectStatus(404, preview());
  await expectStatus(404, thumbnail());
  await db.media.update({ where: { id: media.id }, data: { deletedAt: new Date() } });
  await expectStatus(404, photo.get(cookie, '/preview'));
  await db.media.update({ where: { id: media.id }, data: { deletedAt: null, albums: { connect: { id: album.id } } } });
  await expectStatus(200, preview());
  fs.renameSync(original, original + '.old');
  fs.writeFileSync(original, Buffer.alloc(Number(stats.size)));
  await expectStatus(404, collection.get(albumCookie, '/download?item=' + media.id));
  await expectStatus(404, collection.get(albumCookie, '/archive'));
  fs.unlinkSync(original);
  fs.renameSync(original + '.old', original);
  await expectStatus(200, preview());
});

it('throttles repeated public opens', async () => {
  const link = await create({ items: [{ kind: 'file', target: 'private.txt' }] });
  for (let i = 0; i < 10; i++) await expectStatus(200, link.open());
  await expectStatus(429, link.open());
});
