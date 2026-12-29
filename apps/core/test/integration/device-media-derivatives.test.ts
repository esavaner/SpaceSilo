import fs from 'node:fs';
import { mkdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { sha256 } from '../fixtures/core';
import { type DeviceMediaFixture, startDeviceMedia, manifestFor } from '../fixtures/device-media';
import { MediaService } from '#build/services/media.service';
import { DeviceMediaDerivativesService } from '#build/services/device-media-derivatives.service';
import {
  getThumbnailOutputPath,
  getStoredThumbnailPathForMedia,
  previewForThumbnail,
} from '#build/common/media-assets';
import { MediaDerivativesService } from '#build/services/media-derivatives.service';
import { SettingsService } from '#build/services/settings.service';

let device: DeviceMediaFixture;
let mediaService: MediaService;
let derivatives: DeviceMediaDerivativesService;

beforeAll(async () => {
  device = await startDeviceMedia();
  mediaService = device.app.get(MediaService);
  derivatives = device.app.get(DeviceMediaDerivativesService);
}, 180_000);

const capturedAt = '2024-08-12T12:00:00.000Z';
const image = async (color: string, width = 2100, format: 'jpeg' | 'png' = 'jpeg') =>
  new Uint8Array(
    await sharp({ create: { width, height: 480, channels: 3, background: color } })
      .toFormat(format)
      .toBuffer()
  );
const getMedia = (id: string) => device.prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true } });
const read = (path: string) => device.galleryRequest(path, 'GET');

function stall(suffix: string) {
  // Hold a real, already-selected version without blocking the commit or other fixture jobs.
  const worker = derivatives as unknown as { process: (typeof derivatives)['process'] };
  const processJob = worker.process.bind(worker);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const spy = vi.spyOn(worker, 'process').mockImplementation(async (job) => {
    // Count retries from earlier uploads, but only stall this test's jobs.
    peak = Math.max(peak, ++active);
    try {
      if (!job.path.endsWith(suffix)) return await processJob(job);
      started.resolve();
      await gate.promise;
      const published = await processJob(job);
      finished.resolve();
      return published;
    } finally {
      active--;
    }
  });
  onTestFinished(() => {
    gate.resolve();
    spy.mockRestore();
  });
  return {
    started: started.promise,
    release: () => gate.resolve(),
    finished: finished.promise,
    spy,
    peak: () => peak,
  };
}

it('commits and verifies the whole pair while blocked, then publishes one tile and its album covers', async () => {
  const { prisma, tempDir, createAlbum, checkAssets, finalizeUpload, commitUpload } = device;
  const filename = 'delayed.jpg';
  const blocked = stall(filename);
  const content = await image('red');
  const companion = { filename: 'delayed.mov', role: 'paired-video', content: 'delayed video' };
  const root = await createAlbum('Root');
  const album = await createAlbum('Child', root.id);
  const input = { id: 'delayed', filename, content, companion, capturedAt, albumId: album.id };
  const { result, sessionId, mediaId, receiptId } = await commitUpload(input);
  expect(result.placement).toBe('placed');
  await blocked.started;
  expect(await finalizeUpload(sessionId)).toEqual(result);
  expect(await prisma.deviceMediaUploadSession.findUnique({ where: { id: sessionId } })).toMatchObject({
    status: 'committed',
    mediaId,
    receiptId,
    placement: 'placed',
    completedAt: expect.any(Date),
  });
  expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receiptId } })).toMatchObject({
    mediaId,
    state: 'active',
  });
  const pending = await getMedia(mediaId);
  expect(pending).toMatchObject({
    thumbnailPath: null,
    derivativeDueAt: expect.any(Date),
    capturedAt: new Date(capturedAt),
  });
  expect(pending.files).toHaveLength(2);
  for (const file of pending.files) {
    expect(sha256(new Uint8Array(await readFile(join(tempDir, 'storage', file.path))))).toBe(file.hash);
  }
  const results = await checkAssets(
    [
      {
        assetId: input.id,
        sourceId: 'camera',
        components: manifestFor(content, companion.content),
      },
    ],
    'installation-delayed'
  );
  expect(results).toMatchObject([{ status: 'on-server', verifiedComponents: 2, mediaId }]);
  const gallery = async (id: string, parent = '') => {
    const response = await read(`?itemIds=${id}&viewMode=photos-and-albums${parent ? '&parentAlbumId=' + parent : ''}`);
    const { items } = await response.json();
    expect(items).toHaveLength(1);
    return items[0];
  };
  for (const path of ['thumbnail', 'preview']) {
    const missing = await read(`/photo/${mediaId}/${path}`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
  }
  expect(await gallery(mediaId, album.id)).toMatchObject({ thumbnailPending: true, displayable: false });
  expect(await gallery(album.id, root.id)).toMatchObject({ thumbnailPending: true });
  expect(await gallery(root.id)).toMatchObject({ thumbnailPending: true });
  blocked.release();
  await blocked.finished;
  const ready = await getMedia(mediaId);
  expect(ready).toMatchObject({
    derivativeDueAt: null,
    updatedAt: pending.updatedAt,
    capturedAt: pending.capturedAt,
  });
  expect(ready.files.find((file) => file.role === 'main')?.displayable).toBe(true);
  expect(blocked.spy.mock.calls.filter(([job]) => job.id === mediaId)).toHaveLength(1);
  const cover = { thumbnailPending: false, thumbnailPath: `/api/gallery/photo/${mediaId}/thumbnail` };
  expect(await gallery(mediaId, album.id)).toMatchObject({ ...cover, displayable: true });
  expect(await gallery(album.id, root.id)).toMatchObject(cover);
  expect(await gallery(root.id)).toMatchObject(cover);
  for (const [path, dimensions] of [
    ['thumbnail', { width: 300 }],
    ['preview', { width: 1920 }],
  ] as const) {
    const response = await read(`/photo/${mediaId}/${path}`);
    expect(await sharp(Buffer.from(await response.arrayBuffer())).metadata()).toMatchObject(dimensions);
  }
});

it('recovers interrupted small stills on bootstrap and copies the original preview', async () => {
  const { prisma, tempDir, commitUpload } = device;
  using _wake = vi.spyOn(derivatives, 'wake').mockImplementation(() => {});
  const content = await image('green', 640);
  const { mediaId } = await commitUpload({ id: 'restart', filename: 'restart.jpg', capturedAt, content });
  const row = await getMedia(mediaId);
  const preview = join(tempDir, 'appdata', previewForThumbnail(getStoredThumbnailPathForMedia(row)));
  await mkdir(dirname(preview), { recursive: true });
  await writeFile(`${preview}.pending.jpg`, 'partial');
  const settings = new SettingsService(prisma);
  await settings.onModuleInit();
  const assets = new MediaDerivativesService(prisma, settings);
  const restarted = new DeviceMediaDerivativesService(prisma, assets);
  onTestFinished(() => restarted.onModuleDestroy());
  restarted.onApplicationBootstrap();
  await vi.waitFor(async () => expect((await getMedia(mediaId)).derivativeDueAt).toBeNull());
  expect(await sharp(getThumbnailOutputPath(row)).metadata()).toMatchObject({ width: 300 });
  expect(new Uint8Array(await readFile(preview))).toEqual(content);
  expect(new Uint8Array(await (await read(`/photo/${mediaId}/preview`)).arrayBuffer())).toEqual(content);
});

it('publishes later photos while an earlier job is still running', async () => {
  const blocked = stall('slow.jpg');
  const first = await device.commitUpload({
    id: 'slow',
    filename: 'slow.jpg',
    capturedAt,
    content: await image('teal'),
  });
  await blocked.started;
  const next = await device.commitUpload({
    id: 'fast',
    filename: 'fast.jpg',
    capturedAt,
    content: await image('lime'),
  });
  await vi.waitFor(async () => expect((await getMedia(next.mediaId)).thumbnailPath).toBeTruthy(), { timeout: 5000 });
  expect((await getMedia(first.mediaId)).thumbnailPath).toBeNull();
  blocked.release();
  await blocked.finished;
  expect(blocked.spy.mock.calls.filter(([job]) => job.id === first.mediaId)).toHaveLength(1);
});

it.each([
  { cpus: 2, freeMiB: 4096, format: 'jpeg', limit: 2 },
  { cpus: 8, freeMiB: 256, format: 'jpeg', limit: 2 },
  { cpus: 8, freeMiB: 4096, format: 'jpeg', limit: 3 },
  { cpus: 8, freeMiB: 4096, format: 'png', limit: 2 },
] as const)(
  'bounds a $format burst with $cpus cores and $freeMiB MiB free',
  async ({ cpus, freeMiB, format, limit }) => {
    using _cpu = vi.spyOn(os, 'availableParallelism').mockReturnValue(cpus);
    using _memory = vi.spyOn(process, 'availableMemory').mockReturnValue(freeMiB * 1024 ** 2);
    const { prisma, commitUpload } = device;
    const blocked = stall('-burst.' + format);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = [format, cpus, freeMiB, i, 'burst'].join('-');
      const content = await image('navy', 600 + i * 10 + cpus + freeMiB / 256, format);
      const { mediaId } = await commitUpload({ id, filename: id + '.' + format, content, capturedAt });
      ids.push(mediaId);
      derivatives.wake();
    }
    await blocked.started;
    const where = { id: { in: ids }, derivativeDueAt: { not: null } };
    expect(await prisma.media.count({ where })).toBe(6);
    blocked.release();
    await vi.waitFor(async () => expect(await prisma.media.count({ where })).toBe(0), { timeout: 5000 });
    expect(blocked.peak()).toBe(limit);
    expect(blocked.spy.mock.calls.filter(([job]) => ids.includes(job.id))).toHaveLength(6);
  }
);

it('rolls back publication on a disk error and retries without another finalize', async () => {
  const { tempDir, commitUpload } = device;
  const filename = 'blocked-output.jpg';
  const blocked = stall(filename);
  const content = await image('pink');
  const { mediaId } = await commitUpload({ id: 'blocked-output', filename, content, capturedAt });
  await blocked.started;
  const row = await getMedia(mediaId);
  const target = getThumbnailOutputPath(row);
  await mkdir(target, { recursive: true });
  blocked.release();
  await blocked.finished;
  expect(await getMedia(mediaId)).toMatchObject({
    derivativeAttempts: 1,
    thumbnailPath: null,
    files: [{ displayable: false }],
    updatedAt: row.updatedAt,
  });
  await rmdir(target);
  await vi.waitFor(async () => expect((await getMedia(mediaId)).thumbnailPath).toBeTruthy(), { timeout: 5000 });
  expect(await sharp(target).metadata()).toMatchObject({ width: 300 });
  expect(new Uint8Array(await readFile(join(tempDir, 'storage', row.path)))).toEqual(content);
});

it('bounds codec failures without changing the receipt, original or timestamps', async () => {
  const { prisma, tempDir, commitUpload } = device;
  const input = { id: 'broken', filename: 'broken.heic', content: 'unreadable image', capturedAt };
  const { mediaId, receiptId } = await commitUpload(input);
  const original = await getMedia(mediaId);
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) {
      await prisma.media.update({
        where: { id: mediaId },
        data: { derivativeDueAt: new Date(), updatedAt: original.updatedAt },
      });
      derivatives.wake();
    }
    await vi.waitFor(async () => expect((await getMedia(mediaId)).derivativeAttempts).toBe(attempt), {
      timeout: 5000,
    });
  }
  expect(await getMedia(mediaId)).toMatchObject({
    thumbnailPath: null,
    derivativeDueAt: null,
    capturedAt: new Date(capturedAt),
    updatedAt: original.updatedAt,
    files: [{ displayable: false }],
  });
  expect(await readFile(join(tempDir, 'storage', original.path), 'utf8')).toBe(input.content);
  expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receiptId } })).toMatchObject({
    mediaId,
    state: 'active',
  });
  expect(await (await read(`/photo/${mediaId}`)).json()).toMatchObject({
    thumbnailPending: false,
    displayable: false,
  });
});

it.each(['restore', 'permanent', 'replace', 'scan'] as const)(
  'rejects stale worker output during %s',
  async (action) => {
    const { prisma, tempDir, changePhoto, finalizeUpload, commitUpload, expectCollision } = device;
    const id = 'pending-' + action;
    const filename = id + '.jpg';
    const blocked = stall(filename);
    const content = await image({ restore: 'blue', permanent: 'purple', replace: 'yellow', scan: 'orange' }[action]);
    const { mediaId } = await commitUpload({ id, filename, content, capturedAt });
    await blocked.started;
    const row = await getMedia(mediaId);
    if (action === 'replace') {
      const next = await image('cyan');
      const { sessionId, collision } = await expectCollision({
        id: 'new-version',
        filename,
        content: next,
        capturedAt,
      });
      const committed = await finalizeUpload(sessionId, {
        conflict: 'replace',
        collisionVersion: collision.version,
      });
      expect(committed).toMatchObject({ outcome: 'committed' });
    } else if (action === 'scan') {
      const filePath = join(tempDir, 'storage', row.path);
      const changed = await image('brown');
      await writeFile(filePath, changed);
      await mediaService.indexScannedFile({
        existingFileId: row.files[0].id,
        shelfId: row.shelfId,
        ownerId: row.ownerId,
        filePath,
        originalName: filename,
        stemKey: row.stemKey,
        hash: sha256(changed),
        size: changed.length,
        modifiedAt: (await stat(filePath)).mtime,
      });
    } else {
      await changePhoto(mediaId, 'trash');
      if (action === 'permanent') await changePhoto(mediaId, 'purge');
    }
    blocked.release();
    await blocked.finished;
    expect(fs.existsSync(getThumbnailOutputPath(row))).toBe(false);
    if (action === 'restore') {
      expect((await getMedia(mediaId)).thumbnailPath).toBeNull();
      await changePhoto(mediaId, 'restore');
      await vi.waitFor(async () => expect((await getMedia(mediaId)).thumbnailPath).toBeTruthy());
    } else if (action === 'scan') {
      const current = await getMedia(mediaId);
      expect(current.hash).not.toBe(row.hash);
      expect(current.derivativeDueAt).toBeNull();
      expect(current.thumbnailPath).toBeTruthy();
      expect(fs.existsSync(getThumbnailOutputPath(current))).toBe(true);
    } else {
      expect(await prisma.media.findUnique({ where: { id: mediaId } })).toBeNull();
    }
  }
);
