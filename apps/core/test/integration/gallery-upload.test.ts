import fs from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import os from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import sharp from 'sharp';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { MediaDerivativesService } from '#build/services/media-derivatives.service';
import { startCore, expectJson, expectStatus, httpRequest, setupOwner, uploadForm, sha256 } from '../fixtures/core';

let prisma: import('../../src/common/prisma.service').PrismaService;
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
  ({ accessToken: token } = await setupOwner(baseUrl));
}, 120_000);

function upload(name: string, content: string | Buffer, fields: Record<string, string> = {}) {
  const body = uploadForm(name, content, fields);
  return httpRequest(baseUrl + '/gallery/photo', { token, method: 'POST', body });
}

async function setLimit(maxUploadSize: number) {
  const settings = await expectJson(200, httpRequest(baseUrl + '/settings', { token }));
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
    expect(await expectJson(413, upload('large.mp4', 'x'.repeat(129)))).toMatchObject({
      message: 'api.upload.tooLarge',
    });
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
  const first = await expectJson(201, upload('one.jpg', 'photo one'));
  await expectStatus(201, upload('one.jpg.xmp', 'archive metadata'));
  const second = await expectJson(201, upload('two.jpg', 'photo two'));
  const archive = (items: string[]) =>
    httpRequest(baseUrl + '/files/archive', {
      token,
      method: 'POST',
      body: { shelfId: first.shelfId, source: 'gallery', items },
    });
  const response = await expectStatus(200, archive([first.id, second.id, first.id]));
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(entries).sort()).toEqual(['one.jpg', 'two.jpg']);
  expect(strFromU8(entries['one.jpg']!)).toBe('photo one');
  // Some filesystems normalize Unicode on extraction. Both originals need distinct names there too.
  await prisma.mediaFile.updateMany({ where: { mediaId: first.id }, data: { originalName: 'café.jpg' } });
  await prisma.mediaFile.updateMany({ where: { mediaId: second.id }, data: { originalName: 'cafe\u0301.jpg' } });
  const renamed = await expectStatus(200, archive([first.id, second.id]));
  const duplicates = unzipSync(new Uint8Array(await renamed.arrayBuffer()));
  expect(
    Object.keys(duplicates)
      .map((name) => name.normalize())
      .sort()
  ).toEqual(['café (1).jpg', 'café.jpg']);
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

it('matches undated companions by literal stem even across upload months', async () => {
  const date = { capturedAt: '2021-06-07T00:00:00.000Z' };
  await expectStatus(201, upload('IMGX123.jpg', 'other photo', date));
  const photo = await expectJson(201, upload('IMG_123.jpg', 'target photo', date));
  const sidecar = await expectJson(201, upload('img_123.jpg.xmp', 'target sidecar'));
  expect(sidecar).toMatchObject({ id: photo.id, sidecarCount: 1 });
});

it('keeps a matching RAF with its JPEG and still detects conflicting originals', async () => {
  const date = { capturedAt: '2025-04-18T12:18:08.000Z' };
  const jpeg = await sharp({ create: { width: 10, height: 7, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  const photo = await expectJson(201, upload('_DSF2192.JPG', jpeg, date));
  const raw = () => expectJson(201, upload('_dsf2192.RAF', 'camera original', date));
  expect(await raw()).toMatchObject({ id: photo.id, name: '_DSF2192.JPG', sidecarCount: 1 });
  expect(await raw()).toMatchObject({ id: photo.id, sidecarCount: 1 });
  const files = await prisma.mediaFile.findMany({ where: { mediaId: photo.id }, orderBy: { role: 'asc' } });
  expect(files.map((file) => file.role)).toEqual(['main', 'sidecar:raf']);
  expect(await readFile(join(storage, files[0].path))).toEqual(jpeg);
  expect(await readFile(join(storage, files[1].path), 'utf8')).toBe('camera original');
  for (const name of ['_DSF2192.raf', '_DSF2192.JPG']) {
    expect(await expectJson(409, upload(name, 'different', date))).toMatchObject({
      message: 'api.photosUploadCollision',
    });
  }
});

it('accepts a JPEG after a standalone RAW but does not attach a new file to Trash', async () => {
  const date = { capturedAt: '2025-04-18T12:18:09.000Z' };
  const raw = await expectJson(201, upload('solo.dng', 'standalone raw', date));
  expect(raw).toMatchObject({ name: 'solo.dng', sidecarCount: 0 });
  const jpeg = await sharp({ create: { width: 9, height: 6, channels: 3, background: 'purple' } })
    .jpeg()
    .toBuffer();
  expect(await expectJson(201, upload('solo.jpg', jpeg, date))).toMatchObject({
    id: raw.id,
    name: 'solo.jpg',
    sidecarCount: 1,
  });
  const files = await prisma.mediaFile.findMany({ where: { mediaId: raw.id }, orderBy: { role: 'asc' } });
  expect(files.map((file) => file.role)).toEqual(['main', 'sidecar:dng']);
  const deleted = await expectJson(201, upload('deleted.jpg', 'deleted photo', date));
  await prisma.media.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
  await expectStatus(409, upload('deleted.RAF', 'deleted companion', date));
});

it('keeps the RAW beside the renamed JPEG when the multipart filename is fixed by the phone', async () => {
  const date = { capturedAt: '2025-04-18T12:18:10.000Z' };
  const first = await expectJson(201, upload('camera.jpg', 'old jpeg', date));
  const second = await expectJson(201, upload('camera.jpg', 'new jpeg', { ...date, conflict: 'rename' }));
  expect(second.name).toBe('camera (1).jpg');
  const raw = await expectJson(201, upload('camera.RAF', 'new raw', { ...date, name: 'camera (1).RAF' }));
  expect(raw).toMatchObject({ id: second.id, sidecarCount: 1 });
  expect(await prisma.mediaFile.count({ where: { mediaId: first.id } })).toBe(1);
  expect(await readFile(join(storage, first.shelfId, '_media/2025/04/camera (1).RAF'), 'utf8')).toBe('new raw');
});

it('uses the literal filename for Gallery previews and refuses stale document types in the preview cache', async () => {
  const png = await sharp({ create: { width: 30, height: 15, channels: 3, background: 'green' } })
    .png()
    .toBuffer();
  const photo = await expectJson(201, upload('trip.html#1.png', png));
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
  const settings = await expectJson(200, httpRequest(baseUrl + '/settings', { token }));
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
  const photo = await expectJson(201, upload('alias.jpg', jpeg));
  const { path, id: fileId } = await prisma.mediaFile.findFirstOrThrow({ where: { mediaId: photo.id } });
  const alias = join(storage, 'private.jpg');
  const base = baseUrl + '/gallery/photo/' + photo.id;
  const info = () => httpRequest(base + '/info', { token });
  expect((await expectJson(200, info())).files[0]).toMatchObject({ width: 8, height: 6 });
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
        body: { shelfId: photo.shelfId, source: 'gallery', items: [photo.id] },
      })
    );
    await expectStatus(
      400,
      httpRequest(baseUrl + '/files/archive/read', {
        token,
        method: 'POST',
        body: { shelfId: photo.shelfId, mediaId: photo.id, fileId, offset: 0 },
      })
    );
  } finally {
    fs.unlinkSync(alias);
  }
});

function enableParallelUploads() {
  const cpu = vi.spyOn(os, 'availableParallelism').mockReturnValue(4);
  const memory = vi.spyOn(process, 'availableMemory').mockReturnValue(1024 ** 3);
  onTestFinished(() => {
    cpu.mockRestore();
    memory.mockRestore();
  });
}

it('processes two independent JPEGs at a time on the same shelf', async () => {
  enableParallelUploads();
  const gate = Promise.withResolvers<void>();
  using generate = vi.spyOn(MediaDerivativesService.prototype, 'generate').mockImplementation(async () => {
    await gate.promise;
    return false;
  });
  const uploads = [1, 2, 3].map((n) => upload(`burst-${n}.jpg`, `burst ${n}`));
  try {
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2), { timeout: 5000 });
  } finally {
    gate.resolve();
    await Promise.all(uploads.map((pending) => expectStatus(201, pending)));
  }
  expect(generate).toHaveBeenCalledTimes(3);
});

it('deduplicates simultaneous JPEGs with different names', async () => {
  enableParallelUploads();
  const photo = await sharp({ create: { width: 17, height: 11, channels: 3, background: 'gold' } })
    .jpeg()
    .toBuffer();
  const [first, second] = await Promise.all(
    ['sunset.jpg', 'copy.jpg'].map((name) => expectJson(201, upload(name, photo)))
  );
  expect(second.id).toBe(first.id);
  expect(await prisma.mediaFile.count({ where: { hash: sha256(photo) } })).toBe(1);
});

it('rejects a simultaneous JPEG with the same normalized stem but different bytes', async () => {
  enableParallelUploads();
  const date = { capturedAt: '2021-08-11T00:00:00.000Z' };
  const results = await Promise.all([upload('Lake.jpg', 'first lake', date), upload('lake.JPEG', 'second lake', date)]);
  expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
  const saved = await results.find((response) => response.ok)!.json();
  expect(await prisma.mediaFile.count({ where: { mediaId: saved.id } })).toBe(1);
});

it('deduplicates concurrent content, reads EXIF from disk and preserves collision choices and sidecars', async () => {
  const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'blue' } })
    .withExif({ IFD2: { DateTimeOriginal: '2021:02:14 12:00:00' } })
    .jpeg()
    .toBuffer();
  const original = () => expectJson(201, upload('winter.jpg', photo));
  const [first, second] = await Promise.all([original(), original()]);
  expect(first.id).toBeDefined();
  expect(second.id).toBe(first.id);
  const hash = sha256(photo);
  const files = await prisma.mediaFile.findMany({ where: { hash } });
  expect(files).toHaveLength(1);
  expect(files[0].path).toBe(`${first.shelfId}/_media/2021/02/winter.jpg`);
  expect(await expectJson(201, upload('winter.jpg.xmp', 'metadata'))).toMatchObject({ id: first.id, sidecarCount: 1 });
  expect(await expectJson(409, upload('winter.jpg', 'other'))).toMatchObject({ message: 'api.photosUploadCollision' });
  await expectStatus(409, upload('winter.jpg', 'other', { conflict: 'replace' }));
  const renamed = await expectJson(201, upload('winter.jpg', 'other', { conflict: 'rename' }));
  expect(renamed.id).not.toBe(first.id);
  expect(await original()).toMatchObject({ id: first.id });
  expect(await readFile(join(storage, files[0].path))).toEqual(photo);
  expect(await readFile(join(storage, first.shelfId, '_media/2021/02/winter (1).jpg'), 'utf8')).toBe('other');
  expect(await readdir(staging)).toEqual(['unrelated']);
});

it('edits the index only and restricts a component stream and viewer token to the selected file', async () => {
  const original = 'original content';
  const photo = await expectJson(201, upload('spring.jpg', original, { capturedAt: '2023-01-01' }));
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
  const info = await expectJson(200, httpRequest(base + '/info', { token }));
  expect(info.capturedAt).toBe(capturedAt);
  expect(info.files).toHaveLength(2);
  const [main, sidecar] = info.files;
  expect(main.path).toBe(`${photo.shelfId}/_media/2023/01/spring.jpg`);
  expect(sidecar.originalName).toBe('spring.jpg.xmp');
  expect(await readFile(join(storage, main.path), 'utf8')).toBe(original);
  expect(await readFile(join(storage, sidecar.path), 'utf8')).toBe('spring metadata');
  const component = base + '/components/' + sidecar.id;
  const bytes = await expectStatus(206, httpRequest(component + '/file', { token, headers: { Range: 'bytes=0-5' } }));
  expect(await bytes.text()).toBe('spring');
  expect(bytes.headers.get('cache-control')).toContain('no-store');
  expect(bytes.headers.get('content-disposition')).toContain('spring.jpg.xmp');
  const { token: ticket } = await expectJson(201, httpRequest(component + '/viewer-token', { method: 'POST', token }));
  const url = '/file?viewerToken=' + ticket;
  expect(await (await expectStatus(200, httpRequest(component + url, {}))).text()).toBe('spring metadata');
  await expectStatus(401, httpRequest(base + url, {}));
  await expectStatus(401, httpRequest(base + '/components/' + main.id + url, {}));
  await writeFile(join(storage, sidecar.path), 'changed metadata');
  await expectStatus(404, httpRequest(component + url, {}));
  const other = await expectJson(201, upload('another.bin', 'separate'));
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
  expect(await expectJson(400, httpRequest(baseUrl + '/gallery/photo', { token, method: 'POST', body }))).toMatchObject(
    { message: 'api.commonErrorBadRequest' }
  );
  expect(await readdir(staging)).toEqual(['unrelated']);
});

it('reports a full staging disk without exposing paths or leaving partial files', async () => {
  const create = fs.createWriteStream;
  using _write = vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((path, options) => {
    const stream = create(path, options);
    stream.once('open', () => stream.destroy(Object.assign(new Error(String(path)), { code: 'ENOSPC' })));
    return stream;
  });
  expect(await expectJson(507, upload('full.bin', 'full'))).toMatchObject({ message: 'api.upload.storageFull' });
  expect(await readdir(staging)).toEqual(['unrelated']);
  expect(await prisma.mediaFile.count({ where: { originalName: 'full.bin' } })).toBe(0);
});

it('cleans up after an original cannot be written', async () => {
  const shelf = await prisma.shelf.findFirstOrThrow({ where: { personal: true } });
  const blocked = join(storage, shelf.id, '_media', '2005');
  await mkdir(join(storage, shelf.id, '_media'), { recursive: true });
  await writeFile(blocked, 'keep');
  expect(await expectJson(500, upload('failed.bin', 'failed', { capturedAt: '2005-01-01' }))).toMatchObject({
    message: 'api.upload.writeFailed',
  });
  expect(await readFile(blocked, 'utf8')).toBe('keep');
  expect(await readdir(staging)).toEqual(['unrelated']);
  expect(await prisma.mediaFile.count({ where: { originalName: 'failed.bin' } })).toBe(0);
});
