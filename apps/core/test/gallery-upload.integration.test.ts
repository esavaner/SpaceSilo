import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import { coreFixture, expectStatus, httpRequest } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService;
let baseUrl: string;
let token: string;
let staging: string;
let storage: string;

beforeAll(async () => {
  const fixture = await startCore({
    http: true,
    prepare: async (dir) => {
      storage = join(dir, 'storage');
      staging = join(dir, 'appdata', 'gallery-uploads');
      const abandoned = join(staging, 'upload-ABC123');
      await mkdir(abandoned, { recursive: true });
      await writeFile(join(abandoned, 'partial'), 'unfinished');
      await writeFile(join(staging, 'unrelated'), 'keep');
    },
  });
  prisma = fixture.prisma;
  baseUrl = (await fixture.app.getUrl()) + '/api';
  const setup = await expectStatus(
    201,
    httpRequest(baseUrl + '/setup', {
      method: 'POST',
      body: { email: 'owner@example.test', password: 'test-password', name: 'Owner', serverName: 'Test' },
    })
  );
  token = (await setup.json()).accessToken;
}, 120_000);

function upload(name: string, content: string | Buffer, fields: Record<string, string> = {}) {
  const body = new FormData();
  body.append('file', new Blob([typeof content === 'string' ? content : new Uint8Array(content)]), name);
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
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
