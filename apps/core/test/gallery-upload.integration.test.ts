import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import { coreFixture, expectStatus, httpRequest, setupOwner, uploadForm } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService;
let baseUrl: string;
let token: string;
let staging: string;
let storage: string;

beforeAll(async () => {
  ({ prisma, apiUrl: baseUrl } = await startCore(async (dir) => {
    storage = join(dir, 'storage');
    staging = join(dir, 'appdata', 'gallery-uploads');
    const abandoned = join(staging, 'upload-ABC123');
    await mkdir(abandoned, { recursive: true });
    await writeFile(join(abandoned, 'partial'), 'unfinished');
    await writeFile(join(staging, 'unrelated'), 'keep');
  }));
  token = await setupOwner(baseUrl);
}, 120_000);

function upload(name: string, content: string | Buffer, fields: Record<string, string> = {}) {
  const body = uploadForm(name, content, fields);
  return httpRequest(baseUrl + '/gallery/photo', { token, method: 'POST', body });
}

async function setLimit(maxUploadSize: number) {
  const settings = await (await expectStatus(200, httpRequest(baseUrl + '/settings', { token }))).json();
  return expectStatus(
    200,
    httpRequest(baseUrl + '/settings', { token, method: 'PATCH', body: { ...settings, maxUploadSize } })
  );
}

it('reclaims abandoned upload directories on startup and leaves unrelated files alone', async () => {
  expect(await readdir(staging)).toEqual(['unrelated']);
  expect(await readFile(join(staging, 'unrelated'), 'utf8')).toBe('keep');
});

it('applies owner changes immediately and only rejects files larger than the limit', async () => {
  await setLimit(128);
  try {
    const oversized = await expectStatus(413, upload('large.mp4', 'x'.repeat(129)));
    expect(await oversized.json()).toMatchObject({ message: 'api.upload.tooLarge' });
    expect(await prisma.mediaFile.count({ where: { originalName: 'large.mp4' } })).toBe(0);
    await expectStatus(201, upload('exact.bin', 'x'.repeat(128)));
    await setLimit(129);
    await expectStatus(201, upload('allowed.bin', 'x'.repeat(129)));
    expect(await readdir(staging)).toEqual(['unrelated']);
  } finally {
    await setLimit(10737418240);
  }
});

it('streams an unfinished request to disk and cleans only its files on disconnect', async () => {
  const pending = request(baseUrl + '/gallery/photo', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=partial' },
  });
  pending.on('error', () => {});
  try {
    pending.write('--partial\r\nContent-Disposition: form-data; name="file"; filename="interrupted.mp4"\r\n\r\n');
    pending.write(Buffer.alloc(256 * 1024));
    await vi.waitFor(
      async () => {
        const directory = (await readdir(staging)).find((name) => name.startsWith('upload-'));
        expect(directory).toBeDefined();
        const [file] = await readdir(join(staging, directory!));
        expect((await stat(join(staging, directory!, file))).size).toBeGreaterThan(0);
      },
      { timeout: 5000 }
    );
    await expectStatus(201, upload('parallel.bin', 'another upload'));
    expect(await readdir(staging)).toHaveLength(2);
  } finally {
    pending.destroy();
  }
  await vi.waitFor(async () => expect(await readdir(staging)).toEqual(['unrelated']));
  expect(await prisma.mediaFile.count({ where: { originalName: 'interrupted.mp4' } })).toBe(0);
});

it('archives only the selected Gallery originals and rejects missing or deleted photos', async () => {
  const first = await (await expectStatus(201, upload('one.jpg', 'photo one'))).json();
  await expectStatus(201, upload('one.jpg.xmp', 'archive metadata'));
  const second = await (await expectStatus(201, upload('two.jpg', 'photo two'))).json();
  const archive = (items: string[]) =>
    httpRequest(baseUrl + '/files/archive', {
      token,
      method: 'POST',
      body: { groupId: first.groupId, source: 'gallery', items },
    });
  const response = await expectStatus(200, archive([first.id, second.id, first.id]));
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(entries).sort()).toEqual(['one.jpg', 'two.jpg']);
  expect(strFromU8(entries['one.jpg']!)).toBe('photo one');
  await prisma.mediaFile.updateMany({ where: { mediaId: second.id }, data: { originalName: 'one.jpg' } });
  const renamed = await expectStatus(200, archive([first.id, second.id]));
  const duplicates = unzipSync(new Uint8Array(await renamed.arrayBuffer()));
  expect(Object.keys(duplicates).sort()).toEqual(['one (1).jpg', 'one.jpg']);
  expect(
    Object.values(duplicates)
      .map((bytes) => strFromU8(bytes))
      .sort()
  ).toEqual(['photo one', 'photo two']);
  await expectStatus(400, archive([first.id, 'missing']));
  await prisma.media.update({ where: { id: second.id }, data: { deletedAt: new Date() } });
  await expectStatus(400, archive([first.id, second.id]));
  await prisma.mediaFile.updateMany({ where: { mediaId: first.id }, data: { available: false } });
  await expectStatus(400, archive([first.id]));
});

it('uses the literal filename for Gallery previews and refuses stale document types in the preview cache', async () => {
  const png = await sharp({ create: { width: 30, height: 15, channels: 3, background: 'green' } })
    .png()
    .toBuffer();
  const photo = await (await expectStatus(201, upload('trip.html#1.png', png))).json();
  const base = baseUrl + '/gallery/photo/' + photo.id;
  const preview = async () => {
    const response = await expectStatus(200, httpRequest(base + '/preview', { token }));
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  };
  await preview();
  const { thumbnailPath } = await prisma.media.findUniqueOrThrow({ where: { id: photo.id } });
  const path = thumbnailPath!.replace('thumbnails/', 'previews/').replace('.jpg', '.preview');
  await prisma.mediaDerivative.update({ where: { path }, data: { mimeType: 'text/html' } });
  await preview();
  const settings = await (await expectStatus(200, httpRequest(baseUrl + '/settings', { token }))).json();
  const save = (previewsEnabled: boolean) =>
    expectStatus(
      200,
      httpRequest(baseUrl + '/settings', { token, method: 'PATCH', body: { ...settings, previewsEnabled } })
    );
  await save(false);
  try {
    await preview();
  } finally {
    await save(settings.previewsEnabled);
  }
});

it('rejects hard-linked Gallery originals for metadata, viewing, viewer tickets and ZIPs', async () => {
  const jpeg = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'coral' } })
    .jpeg()
    .toBuffer();
  const photo = await (await expectStatus(201, upload('alias.jpg', jpeg))).json();
  const { path, id: fileId } = await prisma.mediaFile.findFirstOrThrow({ where: { mediaId: photo.id } });
  const alias = join(storage, 'private.jpg');
  const base = baseUrl + '/gallery/photo/' + photo.id;
  const info = () => httpRequest(base + '/info', { token });
  expect((await (await expectStatus(200, info())).json()).files[0]).toMatchObject({ width: 8, height: 6 });
  fs.linkSync(join(storage, path), alias);
  try {
    await expectStatus(400, info());
    await expectStatus(400, httpRequest(base + '/file', { token }));
    await expectStatus(400, httpRequest(base + '/viewer-token', { token, method: 'POST' }));
    await expectStatus(
      400,
      httpRequest(baseUrl + '/files/archive', {
        token,
        method: 'POST',
        body: { groupId: photo.groupId, source: 'gallery', items: [photo.id] },
      })
    );
    await expectStatus(
      400,
      httpRequest(baseUrl + '/files/archive/read', {
        token,
        method: 'POST',
        body: { groupId: photo.groupId, mediaId: photo.id, fileId, offset: 0 },
      })
    );
  } finally {
    fs.unlinkSync(alias);
  }
});

it('deduplicates concurrent content, reads EXIF from disk and preserves collision choices and sidecars', async () => {
  const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'blue' } })
    .withExif({ IFD2: { DateTimeOriginal: '2021:02:14 12:00:00' } })
    .jpeg()
    .toBuffer();
  const responses = await Promise.all([upload('winter.jpg', photo), upload('winter.jpg', photo)]);
  const [first, second] = await Promise.all(responses.map((response) => response.json()));
  expect(first.id).toBeDefined();
  expect(second.id).toBe(first.id);
  const hash = createHash('sha256').update(photo).digest('hex');
  const files = await prisma.mediaFile.findMany({ where: { hash } });
  expect(files).toHaveLength(1);
  expect(files[0].path).toBe(`${first.groupId}/_media/2021/02/winter.jpg`);
  const sidecar = await expectStatus(201, upload('winter.jpg.xmp', 'metadata'));
  expect(await sidecar.json()).toMatchObject({ id: first.id, sidecarCount: 1 });
  const conflict = await expectStatus(409, upload('winter.jpg', 'other'));
  expect(await conflict.json()).toMatchObject({ message: 'api.photosUploadCollision' });
  await expectStatus(409, upload('winter.jpg', 'other', { conflict: 'replace' }));
  await expectStatus(201, upload('winter.jpg', 'other', { conflict: 'rename' }));
  expect(await readFile(join(storage, files[0].path))).toEqual(photo);
  expect(await readFile(join(storage, first.groupId, '_media/2021/02/winter (1).jpg'), 'utf8')).toBe('other');
  expect(await readdir(staging)).toEqual(['unrelated']);
});

it('edits the index only and restricts a component stream and viewer token to the selected file', async () => {
  const original = 'original content';
  const photo = await (await expectStatus(201, upload('spring.jpg', original, { capturedAt: '2023-01-01' }))).json();
  await expectStatus(201, upload('spring.jpg.xmp', 'spring metadata'));
  const base = baseUrl + '/gallery/photo/' + photo.id;
  const change = (data: object) =>
    httpRequest(baseUrl + '/gallery/photo/capture-date', {
      token,
      method: 'PATCH',
      body: { photoIds: [photo.id], ...data },
    });
  const capturedAt = '2018-05-01T12:15:00.000Z';
  for (const invalid of [
    {},
    { capturedAt, offsetMinutes: 1 },
    { offsetMinutes: 1.5 },
    { offsetMinutes: -5000000000 },
    { offsetMinutes: 0 },
    { capturedAt: '2023-02-29T00:00:00Z' },
    { photoIds: [], capturedAt },
  ]) {
    await expectStatus(400, change(invalid));
  }
  await expectStatus(200, change({ capturedAt }));
  const info = await (await expectStatus(200, httpRequest(base + '/info', { token }))).json();
  expect(info.capturedAt).toBe(capturedAt);
  expect(info.files).toHaveLength(2);
  const [main, sidecar] = info.files;
  expect(main.path).toBe(`${photo.groupId}/_media/2023/01/spring.jpg`);
  expect(sidecar.originalName).toBe('spring.jpg.xmp');
  expect(await readFile(join(storage, main.path), 'utf8')).toBe(original);
  expect(await readFile(join(storage, sidecar.path), 'utf8')).toBe('spring metadata');
  const component = base + '/components/' + sidecar.id;
  const bytes = await expectStatus(206, httpRequest(component + '/file', { token, headers: { Range: 'bytes=0-5' } }));
  expect(await bytes.text()).toBe('spring');
  expect(bytes.headers.get('cache-control')).toContain('no-store');
  expect(bytes.headers.get('content-disposition')).toContain('spring.jpg.xmp');
  const { token: ticket } = await (
    await expectStatus(201, httpRequest(component + '/viewer-token', { method: 'POST', token }))
  ).json();
  const url = '/file?viewerToken=' + ticket;
  expect(await (await expectStatus(200, httpRequest(component + url, {}))).text()).toBe('spring metadata');
  await expectStatus(401, httpRequest(base + url, {}));
  await expectStatus(401, httpRequest(base + '/components/' + main.id + url, {}));
  await writeFile(join(storage, sidecar.path), 'changed metadata');
  await expectStatus(404, httpRequest(component + url, {}));
  const other = await (await expectStatus(201, upload('another.bin', 'separate'))).json();
  await expectStatus(
    404,
    httpRequest(baseUrl + '/gallery/photo/' + other.id + '/components/' + sidecar.id + '/file', { token })
  );
  await prisma.mediaFile.update({ where: { id: sidecar.id }, data: { available: false } });
  await expectStatus(404, httpRequest(component + url, {}));
});

it('removes staged files after validation or multipart rejection', async () => {
  await expectStatus(400, upload('bad.bin', 'invalid date', { capturedAt: 'yesterday' }));
  const body = new FormData();
  body.append('file', new Blob(['one']), 'one.bin');
  body.append('file', new Blob(['two']), 'two.bin');
  const response = await expectStatus(400, httpRequest(baseUrl + '/gallery/photo', { token, method: 'POST', body }));
  expect(await response.json()).toMatchObject({ message: 'api.commonErrorBadRequest' });
  expect(await readdir(staging)).toEqual(['unrelated']);
});

it('reports a full staging disk without exposing paths or leaving partial files', async () => {
  const create = fs.createWriteStream;
  const write = vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((path, options) => {
    const stream = create(path, options);
    stream.once('open', () => stream.destroy(Object.assign(new Error(String(path)), { code: 'ENOSPC' })));
    return stream;
  });
  try {
    const response = await expectStatus(507, upload('full.bin', 'full'));
    expect(await response.json()).toMatchObject({ message: 'api.upload.storageFull' });
  } finally {
    write.mockRestore();
  }
  expect(await readdir(staging)).toEqual(['unrelated']);
  expect(await prisma.mediaFile.count({ where: { originalName: 'full.bin' } })).toBe(0);
});

it('cleans up after an original cannot be written', async () => {
  const group = await prisma.group.findFirstOrThrow({ where: { personal: true } });
  const blocked = join(storage, group.id, '_media', '2005');
  await mkdir(join(storage, group.id, '_media'), { recursive: true });
  await writeFile(blocked, 'keep');
  const response = await expectStatus(500, upload('failed.bin', 'failed', { capturedAt: '2005-01-01' }));
  expect(await response.json()).toMatchObject({ message: 'api.upload.writeFailed' });
  expect(await readFile(blocked, 'utf8')).toBe('keep');
  expect(await readdir(staging)).toEqual(['unrelated']);
  expect(await prisma.mediaFile.count({ where: { originalName: 'failed.bin' } })).toBe(0);
});
