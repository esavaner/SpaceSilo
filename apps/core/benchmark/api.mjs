import { openAsBlob } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildQuery,
  FILE_DOWNLOAD_PATH,
  GALLERY_PAGE_SIZE,
  PHOTO_PATH,
  mediaDerivativePath,
  mediaFilePath,
  totalFileSize,
  transferChunkSize,
  transferChunkLength,
} from '@repo/shared/common';
import { expect, it } from 'vitest';
import { expectJson, expectStatus, httpRequest, uploadForm } from '../test/fixtures/core';
import { device as core, useDeviceMedia } from '../test/fixtures/device-media';
import { File, readFixture } from './node-device.mjs';
import { now, percentiles, report, trackTime } from './metrics.mjs';
import { MediaDerivativesService } from '#build/services/media-derivatives.service';
import { AlbumService } from '#build/services/album.service';

const MiB = 1024 ** 2;
useDeviceMedia();

function request(path, body, headers) {
  return httpRequest(core.apiUrl + path, { token: core.token, method: body ? 'POST' : 'GET', body, headers });
}
const json = (path, body) => expectJson(body ? 201 : 200, request(path, body));

async function download(path, { body, headers, size, archiveBytes } = {}) {
  const started = now();
  const response = await expectStatus(headers?.Range ? 206 : 200, request(path, body, headers));
  let firstByteMs;
  let bytes = 0;
  for await (const chunk of response.body) {
    firstByteMs ??= now() - started;
    bytes += chunk.length;
  }
  expect(bytes).toBeGreaterThan(0);
  if (size !== undefined) expect(bytes).toBe(size);
  // The download routes store entries uncompressed. Include the ZIP headers in measured traffic.
  if (archiveBytes !== undefined) expect(bytes).toBeGreaterThan(archiveBytes);
  return { bytes, firstByteMs };
}

async function measure(label, count, run, workers = 1) {
  let index = 0;
  let bytes = 0;
  const times = [];
  const first = [];
  const start = now();
  async function worker() {
    while (index < count) {
      const t = now();
      const result = await run(index++);
      times.push(now() - t);
      bytes += result?.bytes ?? 0;
      if (result?.firstByteMs != null) first.push(result.firstByteMs);
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  const elapsed = now() - start;
  const { p50, p95 } = percentiles(times, 1);
  report(label, {
    count,
    workers,
    totalMs: Math.round(elapsed),
    p50,
    p95: count >= 20 ? p95 : undefined,
    firstByteP50: first.length ? percentiles(first, 1).p50 : undefined,
    bytes: bytes || undefined,
    MiBperSecond: bytes ? Number(((bytes * 1000) / MiB / elapsed).toFixed(1)) : undefined,
  });
}

it('Files uploads, downloads and archives', async () => {
  const shelfId = core.personalShelfId;
  const tiny = new Blob([Buffer.alloc(4096, 42)]);
  const large = new Blob([Buffer.alloc(32 * MiB, 42)]);
  async function upload(name, file, check) {
    const fields = { shelfId, name, newPath: '' };
    if (check) expect((await json('/files/upload-check', fields)).collision).toBe(false);
    const saved = await json('/files', uploadForm(name, file, fields));
    expect(saved.filePath).toBe(name);
    expect(saved.file.size).toBe(file.size);
    return { bytes: file.size };
  }
  for (let i = 0; i < 10; i++) await upload('warm-' + i, tiny, true);
  await measure('Files 4 KiB checked', 100, (i) => upload('checked-' + i, tiny, true));
  await measure('Files 4 KiB without preflight', 100, (i) => upload('direct-' + i, tiny, false));
  await measure('Files 4 KiB checked parallel', 100, (i) => upload('parallel-' + i, tiny, true), 4);
  await measure('Files 32 MiB checked', 5, (i) => upload('large-' + i, large, true));

  const path = buildQuery(FILE_DOWNLOAD_PATH, { shelfId, fileUri: 'large-0' });
  const archive = (item, archiveBytes) =>
    download('/files/archive', { body: { source: 'files', shelfId, items: [item] }, archiveBytes });
  await measure('Files 32 MiB download', 7, () => download(path, { size: large.size }));
  await measure('Files 1 MiB range', 20, (i) =>
    download(path, {
      headers: { Range: 'bytes=' + i * MiB + '-' + ((i + 1) * MiB - 1) },
      size: MiB,
    })
  );
  await measure('Files 32 MiB ZIP', 7, () => archive('large-0', large.size));

  const directory = join(core.tempDir, 'files', shelfId, 'many');
  await mkdir(directory);
  const bytes = await tiny.bytes();
  for (let i = 0; i < 1200; i++) await writeFile(join(directory, 'file-' + i), bytes);
  for (const [sort, skip] of [
    ['name', 0],
    ['name', 1140],
    ['date', 0],
  ]) {
    const list = async () => {
      const rows = await json('/files/all', { items: [{ shelfId, path: 'many' }], sort, skip, take: 61 });
      expect(rows).toHaveLength(skip ? 60 : 61);
    };
    await list();
    await measure('Files list ' + sort + ' skip ' + skip, 9, list);
  }
  await measure('Files 1200 x 4 KiB ZIP', 3, () => archive('many', 1200 * tiny.size));
});

it('Photos manual upload and grid loading', async () => {
  const shelfId = core.personalShelfId;
  const files = readFixture('photos').slice(0, GALLERY_PAGE_SIZE);
  const workers = Number(process.env.GALLERY_UPLOAD_WORKERS ?? 2);
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > GALLERY_PAGE_SIZE) {
    throw new Error('GALLERY_UPLOAD_WORKERS must be between 1 and ' + GALLERY_PAGE_SIZE);
  }
  const photos = [];
  const totals = { generate: 0 };
  {
    using generate = trackTime(core.app.get(MediaDerivativesService), 'generate', totals);
    await measure(
      'Photos upload',
      files.length,
      async (i) => {
        const { asset, size } = files[i];
        const file = await openAsBlob(new File(asset.uri).path, { type: 'image/jpeg' });
        const photo = await json(PHOTO_PATH, uploadForm(asset.filename, file, { shelfId, name: asset.filename }));
        expect(photo.thumbnailPath).toBeTruthy();
        photos[i] = { id: photo.id, size };
        return { bytes: size };
      },
      Math.min(workers, files.length)
    );
  }
  report('Photos derivative ms during uploads', Math.round(totals.generate));
  expect(new Set(photos.map(({ id }) => id)).size).toBe(files.length);
  const path = buildQuery('/gallery', { viewMode: 'photos-and-albums', take: GALLERY_PAGE_SIZE, shelfIds: shelfId });
  const page = async () => {
    const { items } = await json(path);
    expect(items).toHaveLength(files.length);
  };
  await page();
  await measure('Photos first page', 15, page);
  const get = (kind) => (i) => download(mediaDerivativePath(photos[i].id, kind));
  await measure('Photos thumbnails', photos.length, get('thumbnail'), 6);
  await measure('Photos previews', photos.length, get('preview'), 3);
  await measure('Photos originals', Math.min(10, photos.length), (i) =>
    download(mediaFilePath(photos[i].id), { size: photos[i].size })
  );
  const selected = photos.slice(0, 10);
  const items = selected.map(({ id }) => id);
  await measure('Photos ZIP', 3, () =>
    download('/files/archive', { body: { shelfId, source: 'gallery', items }, archiveBytes: totalFileSize(selected) })
  );
  // Multi-source ZIPs read one chunk at a time. Exclude client hashing and ZIP assembly.
  const manifest = await expectJson(200, request('/files/archive/originals', { shelfId, items }));
  const chunks = [];
  for (const { id: mediaId, size } of selected) {
    const entry = manifest.find((file) => file.mediaId === mediaId);
    expect(entry?.size).toBe(size);
    for (let offset = 0; offset < size; offset += transferChunkSize) {
      chunks.push({
        body: { shelfId, mediaId, fileId: entry.fileId, offset },
        size: transferChunkLength(size, offset),
      });
    }
  }
  await measure('Photos archive chunks', chunks.length, (i) => download('/files/archive/read', chunks[i]));
});

it('Gallery queries with 50,000 indexed photos', async () => {
  const { prisma, app, userId: ownerId } = core;
  const { id: shelfId } = await prisma.shelf.create({ data: { name: 'Indexed', ownerId } });
  // This shelf only serves metadata. Keep identifier lengths comparable to real media IDs.
  await prisma.$executeRaw`
    INSERT INTO "Media" (id, path, hash, "stemKey", "ownerId", "shelfId", "capturedAt", "updatedAt", "thumbnailPath")
    SELECT 'p' || lpad(n::text, 24, '0'), n || '.jpg', lpad(n::text, 64, '0'), n, ${ownerId}, ${shelfId},
           timestamp '2020-01-01' + n * interval '1 minute', now(), 'thumbnails/' || n || '.jpg'
    FROM generate_series(1, 50000) n`;
  await prisma.$executeRaw`
    INSERT INTO "MediaFile" (id, "mediaId", "originalName", path, hash, size, displayable)
    SELECT id, id, path, path, hash, 5000000, true FROM "Media" WHERE "shelfId" = ${shelfId}`;
  await prisma.$executeRaw`ANALYZE "Media"`;
  await prisma.$executeRaw`ANALYZE "MediaFile"`;

  const query = { shelfIds: shelfId, viewMode: 'photos-and-albums' };
  async function repeat(label, run) {
    await run();
    await measure(label, 9, run);
  }
  const page =
    (params, count, ids = []) =>
    async () => {
      const { items } = await json(
        buildQuery('/gallery', { ...query, take: GALLERY_PAGE_SIZE, ...params, itemIds: ids })
      );
      expect(items).toHaveLength(count);
      for (const album of items.filter((item) => item.type === 'album')) {
        expect(album.thumbnailPath).toBeTruthy();
        expect(album.photoCount).toBe(Number(album.name));
      }
    };
  await repeat('Gallery first page', page({}, GALLERY_PAGE_SIZE));
  const oldest = Array.from({ length: GALLERY_PAGE_SIZE }, (_, i) => 'p' + String(i + 1).padStart(24, '0'));
  await repeat('Gallery deep jump', page({ take: oldest.length * 2 }, oldest.length, oldest));
  for (const includeMainSizes of [false, true]) {
    const path = buildQuery('/gallery/timeline', { ...query, includeMainSizes });
    await repeat('Gallery timeline sizes=' + includeMainSizes, async () => {
      const response = await expectStatus(200, request(path));
      const [group] = await response.json();
      expect(group.ids).toHaveLength(50000);
      expect(group.dates).toHaveLength(50000);
      expect(group.mainSizes?.length).toBe(includeMainSizes ? 50000 : undefined);
      return { bytes: Number(response.headers.get('content-length')) };
    });
  }

  const albums = app.get(AlbumService);
  const covers = new Map();
  for (const size of [10, 50000]) {
    const { id } = await prisma.album.create({ data: { ownerId, shelfId, name: String(size) } });
    covers.set(size, id);
    await prisma.$executeRaw`
      INSERT INTO "_AlbumToMedia" ("A", "B")
      SELECT ${id}, id FROM "Media" WHERE "shelfId" = ${shelfId} ORDER BY "capturedAt" LIMIT ${size}`;
    await prisma.$executeRaw`ANALYZE "_AlbumToMedia"`;
    await repeat('Gallery refresh date ' + size, () => albums.refreshAlbums([id]));
    await repeat(
      'Gallery album ' + size,
      page({ parentAlbumId: id, viewMode: 'photos-only' }, Math.min(size, GALLERY_PAGE_SIZE))
    );
  }
  await prisma.$executeRaw`ANALYZE "Album"`;
  // The small album only contains old photos. Looking up its cover in date order can walk the entire shelf.
  for (const [size, id] of covers) {
    await repeat('Gallery album tile ' + size, page({ viewMode: 'albums-only' }, 1, [id]));
  }
  await repeat('Gallery all photos assigned', page({}, 2));
});
