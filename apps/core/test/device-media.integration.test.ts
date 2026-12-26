import { Logger } from '@nestjs/common';
import { DEVICE_MEDIA_DIRECT_UPLOAD_MAX, DEVICE_MEDIA_UPLOAD_CHUNK_MAX, type MediaFile } from '@repo/shared/common';
import type {
  DeviceMediaAssetCheckRequest,
  DeviceMediaHashCheckResult,
  DeviceMediaUploadStartResponse,
  DeviceMediaUploadFinalizeResponse,
} from '@repo/shared/server';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { assert, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  changePhotos,
  startCore,
  expectJson,
  expectStatus,
  httpRequest,
  importBuilt,
  setupDevice,
  uploadForm,
} from './core-fixture';
import { phoneCompanions } from '../../shared/test/phone-companions';

let prisma: import('../src/common/prisma.service').PrismaService;
let deviceMedia: import('../src/services/device-media.service').DeviceMediaService;
let purges: import('../src/services/gallery-purge.service').GalleryPurgeService;
let deviceMediaUpload: import('../src/services/device-media-upload.service').DeviceMediaUploadService;
let mediaService: import('../src/services/media.service').MediaService;
let derivatives: import('../src/services/device-media-derivatives.service').DeviceMediaDerivativesService;
let tempDir: string;
let baseUrl: string;
let token: string;
let userId: string;
let personalShelfId: string;
let assetCounter = 0;

const createAlbum = (name: string, parentId?: string) =>
  prisma.album.create({ data: { name, ownerId: userId, shelfId: personalShelfId, parentId }, select: { id: true } });

function galleryRequest(path: string, method: string, body?: object) {
  return httpRequest(baseUrl + '/api/gallery' + path, { token, method, body });
}

async function changePhoto(id: string, action: 'trash' | 'restore' | 'purge', status = 200) {
  const { shelfId } = await prisma.media.findUniqueOrThrow({ where: { id }, select: { shelfId: true } });
  await expectStatus(status, changePhotos(baseUrl + '/api', token, action, shelfId, [id]));
}

const transferStep = (step: string, body: object, status = 201) =>
  expectJson(status, galleryRequest('/transfer/' + step, 'POST', body));

async function prepareMove(mediaId: string, destinationShelfId: string) {
  const { shelfId, updatedAt } = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
  const action = 'move';
  const { id, publicKey } = await transferStep('start', { shelfId: destinationShelfId, action });
  const { ticket, ...manifest } = await transferStep('snapshot', {
    id,
    publicKey,
    action,
    shelfId,
    destinationShelfId,
    mediaId,
    version: updatedAt.toISOString(),
  });
  const { signature } = await transferStep('commit', { id, ...manifest, localShelfId: shelfId });
  return { id, ticket, signature };
}

type Content = string | Uint8Array<ArrayBuffer>;
const hash = (content: Content) => createHash('sha256').update(content).digest('hex');

function manifestFor(main: Content, pairedVideo?: string) {
  return [
    { role: 'main', sha256: hash(main) },
    ...(pairedVideo === undefined ? [] : [{ role: 'paired-video', sha256: hash(pairedVideo) }]),
  ];
}

function stagingRoot(sessionId: string) {
  return join(tempDir, 'appdata', 'device-media-uploads', sessionId);
}

function requestCheck(assets: unknown[], installationId = 'device-installation') {
  return galleryRequest('/device-media/check', 'POST', { installationId, assets });
}

type UploadInput = {
  id: string;
  filename: string;
  content: Content;
  sourceId?: string;
  assetId?: string;
  albumId?: string;
  capturedAt?: string;
  allowDeletionOverride?: boolean;
  companion?: { filename: string; content: string; role: string };
};

function uploadParts(input: UploadInput) {
  const main = { role: 'main', filename: input.filename, content: input.content };
  return input.companion ? [main, input.companion] : [main];
}

function startUpload(input: UploadInput) {
  const components = uploadParts(input).map(({ role, filename, content }) => ({
    role,
    filename,
    sha256: hash(content),
    size: Buffer.byteLength(content),
  }));
  return galleryRequest('/device-media/upload', 'POST', {
    clientUploadId: input.id,
    installationId: `installation-${input.id}`,
    sourceId: input.sourceId ?? 'camera',
    assetId: input.assetId ?? input.id,
    components,
    capturedAt: input.capturedAt,
    albumId: input.albumId,
    allowDeletionOverride: input.allowDeletionOverride,
  });
}

function sendUploadChunk(sessionId: string, componentId: string, offset: number, content: Content) {
  const body = new FormData();
  body.append('offset', String(offset));
  body.append('chunk', new Blob([content]), 'chunk.bin');
  return galleryRequest(`/device-media/upload/${sessionId}/chunks/${componentId}`, 'POST', body);
}

function finalizeUpload(sessionId: string, body: object = {}) {
  return galleryRequest(`/device-media/upload/${sessionId}/finalize`, 'POST', body);
}

function uploadGalleryFile(name: string, content: string, conflict?: 'rename') {
  const body = uploadForm(name, content, {
    shelfId: personalShelfId,
    capturedAt: '2024-07-08T12:00:00.000Z',
    conflict,
  });
  return galleryRequest('/photo', 'POST', body);
}

async function openUpload(input: UploadInput) {
  const { outcome, session }: DeviceMediaUploadStartResponse = await expectJson(201, startUpload(input));
  expect(outcome).toBe('upload');
  assert.isDefined(session);
  return session;
}

async function stageUpload(input: UploadInput, chunkSize = Number.POSITIVE_INFINITY) {
  const session = await openUpload(input);
  const contents = uploadParts(input).map(({ content }) => Buffer.from(content));
  expect(session.components).toHaveLength(contents.length);
  for (const [index, component] of session.components.entries()) {
    let offset = component.bytesReceived;
    while (offset < contents[index].length) {
      const end = Math.min(contents[index].length, offset + chunkSize);
      const response = await sendUploadChunk(session.id, component.id, offset, contents[index].slice(offset, end));
      expect(response.status).toBe(201);
      offset = (await response.json()).bytesReceived;
      expect(offset).toBe(end);
    }
  }
  return session.id;
}

async function finishUpload(input: UploadInput, chunkSize?: number) {
  const sessionId = await stageUpload(input, chunkSize);
  const result: DeviceMediaUploadFinalizeResponse = await expectJson(201, finalizeUpload(sessionId));
  return { sessionId, result };
}

async function commitUpload(input: UploadInput, chunkSize?: number) {
  const { sessionId, result } = await finishUpload(input, chunkSize);
  expect(result.outcome).toBe('committed');
  assert.isDefined(result.mediaId);
  return { sessionId, result, mediaId: result.mediaId, receiptId: result.receiptId };
}

async function expectCollision(input: UploadInput, chunkSize?: number) {
  const { sessionId, result } = await finishUpload(input, chunkSize);
  expect(result.outcome).toBe('collision');
  assert.isDefined(result.collision);
  return { sessionId, collision: result.collision };
}

function runReplacementProcess(phase: string, sessionId = '', version = '') {
  const script = fileURLToPath(new URL('./device-media-replacement-process.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, phase, sessionId, version, userId], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(phase === 'restart' ? 0 : 86);
}

async function createMedia({
  shelfId = personalShelfId,
  ownerId = userId,
  main,
  pairedVideo,
}: {
  shelfId?: string;
  ownerId?: string;
  main: string;
  pairedVideo?: string;
}) {
  assetCounter += 1;
  const stem = `device-${assetCounter}`;
  const files = [
    { name: `${stem}.jpg`, content: main, role: 'main' },
    ...(pairedVideo === undefined ? [] : [{ name: `${stem}.mov`, content: pairedVideo, role: 'paired-video' }]),
  ];
  for (const file of files) {
    const filePath = join(tempDir, 'storage', shelfId, file.name);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content);
  }
  const [primary] = files;
  return prisma.media.create({
    data: {
      path: `${shelfId}/${primary.name}`,
      hash: hash(primary.content),
      stemKey: stem,
      ownerId,
      shelfId,
      files: {
        create: files.map((file) => ({
          originalName: file.name,
          path: `${shelfId}/${file.name}`,
          hash: hash(file.content),
          size: Buffer.byteLength(file.content),
          role: file.role,
          displayable: true,
        })),
      },
    },
    include: { files: true },
  });
}

async function backedUpPhoto(main: string, installationId: string, assetId = main) {
  const media = await createMedia({ main });
  const asset = { sourceId: 'camera', assetId, components: manifestFor(main) };
  const receipt = await deviceMedia.commitReceipt({
    userId,
    installationId,
    sourceId: asset.sourceId,
    assetId,
    manifest: asset.components,
    mediaId: media.id,
  });
  return { asset, media, receipt };
}

function recreateIndex(media: Awaited<ReturnType<typeof createMedia>>, available: boolean) {
  const { path, hash, stemKey } = media;
  return prisma.media.create({
    data: {
      path,
      hash,
      stemKey: stemKey + '-recreated',
      ownerId: userId,
      shelfId: personalShelfId,
      files: {
        create: {
          originalName: stemKey + '.jpg',
          path,
          hash,
          size: media.files[0].size,
          role: 'main',
          displayable: true,
          available,
        },
      },
    },
    select: { id: true },
  });
}

beforeAll(async () => {
  const fixture = await startCore(async (dir) => {
    await mkdir(join(dir, 'appdata', 'device-media-uploads', 'startup-orphan'), { recursive: true });
  });
  const { app } = fixture;
  ({ prisma, tempDir, baseUrl } = fixture);
  const { DeviceMediaService } = await importBuilt('services/device-media.service');
  deviceMedia = app.get(DeviceMediaService);
  const { GalleryPurgeService } = await importBuilt('services/gallery-purge.service');
  purges = app.get(GalleryPurgeService);
  const { DeviceMediaUploadService } = await importBuilt('services/device-media-upload.service');
  deviceMediaUpload = app.get(DeviceMediaUploadService);
  const { MediaService } = await importBuilt('services/media.service');
  mediaService = app.get(MediaService);
  const { DeviceMediaDerivativesService } = await importBuilt('services/device-media-derivatives.service');
  derivatives = app.get(DeviceMediaDerivativesService);

  ({ userId, personalShelfId, token } = await setupDevice(fixture));
}, 180_000);

async function expectIndependentChecks(
  assets: DeviceMediaAssetCheckRequest[],
  expected: Omit<DeviceMediaHashCheckResult, 'sourceId' | 'assetId' | 'requiredComponents'>[]
) {
  const results = assets.map(({ sourceId, assetId, components }, index) => ({
    sourceId,
    assetId,
    requiredComponents: components.length,
    ...(expected[index].mediaId && { shelfId: personalShelfId, contentVersion: expect.stringMatching(/^[\w-]{43}$/) }),
    ...expected[index],
  }));
  const check = async (batch: typeof assets) => {
    const response = await requestCheck(batch);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.personalShelfId).toBe(personalShelfId);
    return body.results;
  };
  for (const [index, asset] of assets.entries()) {
    expect(await check([asset])).toEqual([results[index]]);
  }
  expect(await check(assets)).toEqual(results);
  expect(await check([...assets].reverse())).toEqual([...results].reverse());
}

describe('Gallery Trash expiry', () => {
  const old = new Date(Date.now() - 10 * 86_400_000);
  const retention = (trashRetentionDays: number | null) =>
    prisma.instanceSettings.update({ where: { id: 1 }, data: { trashRetentionDays } });

  beforeEach(async ({ onTestFinished }) => {
    await retention(7);
    onTestFinished(async () => {
      await retention(null);
    });
  });

  async function trashed(name: string) {
    const companion = name + ' companion';
    const media = await createMedia({ main: name, pairedVideo: companion });
    const manifest = manifestFor(name, companion);
    const receipt = await deviceMedia.commitReceipt({
      userId,
      installationId: 'expiry',
      sourceId: 'camera',
      assetId: name,
      manifest,
      mediaId: media.id,
    });
    await changePhoto(media.id, 'trash');
    const target = await prisma.media.update({ where: { id: media.id }, data: { deletedAt: old } });
    const paths = media.files
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((file) => join(tempDir, 'storage', file.path));
    const state = () => prisma.deviceMediaReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
    const markers = () =>
      prisma.deviceMediaDeletionMarker.count({ where: { userId, manifestKey: receipt.manifestKey } });
    return { target, paths, state, markers, files: media.files };
  }

  it('applies one server period to personal and shared media, preserving receipts and deletion markers', async () => {
    const { target, paths, state, markers } = await trashed('expired');
    await retention(null);
    const other = await prisma.shelf.create({ data: { ownerId: userId, name: 'Other' } });
    const shared = await createMedia({ shelfId: other.id, main: 'other shelf' });
    await prisma.media.update({ where: { id: shared.id }, data: { deletedAt: old } });
    const album = await prisma.album.create({
      data: {
        ownerId: userId,
        shelfId: personalShelfId,
        name: 'Keep',
        deletedAt: old,
        media: { connect: { id: target.id } },
      },
    });
    await purges.run();
    expect(paths.every((path) => fs.existsSync(path))).toBe(true);
    expect(await prisma.media.findUnique({ where: { id: shared.id } })).toMatchObject({ deletedAt: old });
    const page = async () => {
      const request = httpRequest(baseUrl + '/api/trash/page', {
        token,
        method: 'POST',
        body: { section: 'photos', shelfIds: [personalShelfId, other.id], skip: 0 },
      });
      return (await expectJson(201, request)).items;
    };
    expect(await page()).not.toContainEqual(expect.objectContaining({ expiresAt: expect.anything() }));
    await retention(14);
    const expiresAt = new Date(old.getTime() + 14 * 86_400_000).toISOString();
    const visible = await page();
    expect(visible).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: album.id, kind: 'album' }),
        expect.objectContaining({ id: target.id, expiresAt }),
        expect.objectContaining({ id: shared.id, expiresAt }),
      ])
    );
    expect(visible).not.toContainEqual(expect.objectContaining({ id: album.id, expiresAt: expect.anything() }));
    await retention(7);
    await Promise.all([purges.run(), purges.run()]);
    expect(paths.some((path) => fs.existsSync(path))).toBe(false);
    expect(await prisma.media.findUnique({ where: { id: target.id } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: shared.id } })).toBeNull();
    expect(fs.existsSync(join(tempDir, 'storage', shared.path))).toBe(false);
    expect(await prisma.album.findUnique({ where: { id: album.id } })).toMatchObject({ deletedAt: old });
    expect(await state()).toMatchObject({ mediaId: target.id, state: 'purged' });
    expect(await markers()).toBe(1);
    await purges.run();
    expect(await markers()).toBe(1);
  });

  it('rechecks the server policy, restore and re-trash timestamp after selecting an expired item', async () => {
    const { target, paths, state, markers } = await trashed('restore race');
    const stale = () => purges.purge(target, { retentionDays: 7 });
    const lock = deviceMedia.lockReceiptOwners.bind(deviceMedia);
    using disable = vi.spyOn(deviceMedia, 'lockReceiptOwners').mockImplementationOnce(async (ids, tx) => {
      await retention(null);
      return lock(ids, tx);
    });
    expect(await stale()).toBe(false);
    expect(disable).toHaveBeenCalledOnce();
    await retention(14);
    expect(await stale()).toBe(false);
    await retention(7);
    const purge = purges.purge.bind(purges);
    using restore = vi.spyOn(purges, 'purge').mockImplementationOnce(async (item, request) => {
      await changePhoto(item.id, 'restore');
      return purge(item, request);
    });
    await purges.run();
    expect(restore).toHaveBeenCalledOnce();
    expect(await state()).toMatchObject({ state: 'active' });
    await changePhoto(target.id, 'trash');
    expect(await stale()).toBe(false);
    await purges.run();
    expect(await state()).toMatchObject({ state: 'trashed' });
    expect(await markers()).toBe(0);
    expect(paths.every((path) => fs.existsSync(path))).toBe(true);
  });

  it('leaves a photo re-trashed after the restore request in Trash', async () => {
    const { target, state } = await trashed('newer deletion');
    const deletedAt = new Date(Date.now() + 60_000);
    const lock = deviceMedia.lockReceiptOwners.bind(deviceMedia);
    using race = vi.spyOn(deviceMedia, 'lockReceiptOwners').mockImplementationOnce(async (ids, tx) => {
      await prisma.media.update({ where: { id: target.id }, data: { deletedAt } });
      return lock(ids, tx);
    });
    const result = await expectJson(200, changePhotos(baseUrl + '/api', token, 'restore', target.shelfId, [target.id]));
    expect(race).toHaveBeenCalled();
    expect(result.count).toBe(0);
    expect(await state()).toMatchObject({ state: 'trashed' });
  });

  it('defers a protected version through the last cleanup operation and rejects a manual purge', async () => {
    const { target, files, paths, state } = await trashed('protected');
    const { mediaContentVersion } = await importBuilt('common/media-assets');
    const protection = { mediaId: target.id, contentVersion: mediaContentVersion(files) };
    await prisma.deviceMediaCleanupProtection.createMany({
      data: ['a', 'b'].map((operationId) => ({ ...protection, operationId })),
    });
    expect(await purges.purge(target, { retentionDays: 7 })).toBe(false);
    await changePhoto(target.id, 'purge', 409);
    await prisma.deviceMediaCleanupProtection.deleteMany({ where: { ...protection, operationId: 'a' } });
    await purges.run();
    expect(await state()).toMatchObject({ state: 'trashed' });
    expect(paths.every((path) => fs.existsSync(path))).toBe(true);
    await prisma.deviceMediaCleanupProtection.deleteMany({ where: protection });
    await purges.run();
    expect(await state()).toMatchObject({ state: 'purged' });
  });

  it('rolls back a partial move if a companion changes, continues the sweep and retries safely', async () => {
    const { target, paths, state, markers } = await trashed('interrupted');
    const next = await trashed('independent');
    const originals = await Promise.all(paths.map((path) => readFile(path)));
    const mark = deviceMedia.markPurged.bind(deviceMedia);
    using change = vi.spyOn(deviceMedia, 'markPurged').mockImplementation(async (item, tx) => {
      await mark(item, tx);
      if (item.id === target.id) await writeFile(paths[1], 'external edit');
    });
    await purges.run();
    change.mockRestore();
    expect(await readFile(paths[0])).toEqual(originals[0]);
    expect(await readFile(paths[1], 'utf8')).toBe('external edit');
    expect(await state()).toMatchObject({ state: 'trashed' });
    expect(await markers()).toBe(0);
    expect(await next.state()).toMatchObject({ state: 'purged' });
    await purges.run();
    expect(await readFile(paths[1], 'utf8')).toBe('external edit');
    await writeFile(paths[1], originals[1]);
    await purges.run();
    expect(await state()).toMatchObject({ state: 'purged' });
    expect(await markers()).toBe(1);
  });

  it('retries committed cleanup without touching a new file at the original name', async () => {
    const { target, paths, state } = await trashed('retry unlink');
    using unlink = vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(new Error('busy'));
    await purges.run();
    unlink.mockRestore();
    expect(await state()).toMatchObject({ state: 'purged' });
    const where = { mediaId: target.id };
    expect(await prisma.galleryPurge.findUnique({ where })).toMatchObject({ committed: true });
    await writeFile(paths[0], 'new file');
    await retention(null);
    await purges.run();
    expect(await prisma.galleryPurge.findUnique({ where })).toBeNull();
    expect(await readFile(paths[0], 'utf8')).toBe('new file');
    expect((await readdir(dirname(paths[0]))).some((file) => file.startsWith('.stowfinch-purge-'))).toBe(false);
  });

  it('recovers interrupted staging after expiry is disabled without overwriting a collision', async () => {
    const { target, paths, files, state } = await trashed('uncommitted');
    await retention(null);
    const job = await prisma.galleryPurge.create({
      data: { shelfId: personalShelfId, mediaId: target.id, paths: files.map((file) => file.path) },
    });
    const staged = join(dirname(paths[0]), `.stowfinch-purge-${job.id}-0`);
    const bytes = await readFile(paths[0]);
    await fs.promises.rename(paths[0], staged);
    await writeFile(paths[0], 'another file');
    await purges.run();
    expect(await readFile(paths[0], 'utf8')).toBe('another file');
    expect(await readFile(staged)).toEqual(bytes);
    await rm(paths[0]);
    await purges.run();
    expect(await readFile(paths[0])).toEqual(bytes);
    expect(await state()).toMatchObject({ state: 'trashed' });
    expect(await prisma.galleryPurge.findUnique({ where: { id: job.id } })).toBeNull();
  });
});

describe('device media backup checks', () => {
  it('resumes a split phone set and verifies every stored byte, role and receipt on replay', async () => {
    const components = phoneCompanions.map(({ filename, role, bytes }) => ({
      role,
      filename,
      size: Buffer.byteLength(bytes),
      sha256: hash(bytes),
    }));
    const identity = { sourceId: 'camera-194', assetId: 'asset-194', installationId: 'phone-194' };
    const start = async (): Promise<DeviceMediaUploadStartResponse> => {
      const request = galleryRequest('/device-media/upload', 'POST', {
        ...identity,
        components,
        clientUploadId: 'split-194',
      });
      return expectJson(201, request);
    };
    const { session } = await start();
    assert.isDefined(session);
    const send = async (position: number, offset = 0, end?: number) => {
      const part = session.components[position];
      const bytes = phoneCompanions[position].bytes.slice(offset, end);
      await expectStatus(201, sendUploadChunk(session.id, part.id, offset, bytes));
    };
    await send(0);
    await send(1, 0, 3);
    expect(await prisma.deviceMediaReceipt.count({ where: identity })).toBe(0);
    const resumed = await start();
    assert.isDefined(resumed.session);
    expect(resumed.session.id).toBe(session.id);
    expect(resumed.session.components.map((c) => c.bytesReceived)).toEqual([components[0].size, 3, 0, 0]);
    for (const component of resumed.session.components) {
      if (component.bytesReceived < component.size) await send(component.position, component.bytesReceived);
    }
    const committed = await expectStatus(201, finalizeUpload(session.id));
    const { mediaId, receiptId }: DeviceMediaUploadFinalizeResponse = await committed.json();
    assert.isDefined(mediaId);
    assert.isDefined(receiptId);
    const manifest = components.map(({ role, sha256 }) => ({ role, sha256 }));
    for (let pass = 0; pass < 2; pass++) {
      if (pass) expect(await start()).toMatchObject({ outcome: 'committed', mediaId, receiptId });
      const check = await requestCheck(
        [{ sourceId: identity.sourceId, assetId: identity.assetId, components: manifest }],
        identity.installationId
      );
      expect(await check.json()).toMatchObject({
        results: [
          {
            status: 'on-server',
            mediaId,
            receiptId,
            requiredComponents: 4,
            verifiedComponents: 4,
          },
        ],
      });
      const files: MediaFile[] = await prisma.mediaFile.findMany({ where: { mediaId } });
      expect(files).toHaveLength(phoneCompanions.length);
      for (const { role, bytes } of phoneCompanions) {
        const file = files.find((file) => file.role === role);
        assert.isDefined(file);
        expect(file.hash).toBe(hash(bytes));
        expect(await readFile(join(tempDir, 'storage', ...file.path.split('/')))).toEqual(Buffer.from(bytes));
      }
      const receipts = await prisma.deviceMediaReceipt.findMany({ where: identity });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ id: receiptId, mediaId, state: 'active' });
      expect(receipts[0].manifest).toHaveLength(manifest.length);
      expect(receipts[0].manifest).toEqual(expect.arrayContaining(manifest));
    }
  });

  it.each([2 ** 31, 10 * 2 ** 30])('stores and returns a numeric media size of %i bytes', async (size) => {
    const media = await createMedia({ main: `large video metadata ${size}` });
    await prisma.mediaFile.update({ where: { id: media.files[0].id }, data: { size } });
    expect(await expectJson(200, galleryRequest(`/photo/${media.id}/info`, 'GET'))).toMatchObject({
      files: [{ size }],
    });
  });

  it('rejects oversized multipart chunks without advancing the upload and accepts the exact limit', async () => {
    const content = new Uint8Array(DEVICE_MEDIA_UPLOAD_CHUNK_MAX);
    const session = await openUpload({ id: 'chunk-limit', filename: 'chunk-limit.mp4', content });
    const componentId = session.components[0].id;
    expect(
      await expectJson(413, sendUploadChunk(session.id, componentId, 0, new Uint8Array(content.length + 1)))
    ).toMatchObject({ message: 'api.deviceMediaUploadChunkLimit' });
    const component = await prisma.deviceMediaUploadComponent.findUniqueOrThrow({ where: { id: componentId } });
    expect(component.bytesReceived).toBe(0n);
    expect(await expectJson(201, sendUploadChunk(session.id, componentId, 0, content))).toMatchObject({
      bytesReceived: content.length,
    });
  });

  it('streams a photo to staging, bounds the request, and only commits the verified bytes', async () => {
    const content = new Uint8Array(DEVICE_MEDIA_UPLOAD_CHUNK_MAX + 1).fill(17);
    const input = { id: 'direct', filename: 'direct.jpg', content };
    const session = await openUpload(input);
    const send = (target: typeof session, body: BodyInit) =>
      fetch(baseUrl + '/api/gallery/device-media/upload/' + target.id + '/components/' + target.components[0].id, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
        body,
      });
    await expectStatus(400, send(session, 'too short'));
    await expectStatus(400, send(session, new Uint8Array(content.length + 1)));
    const tooBig = await openUpload({
      ...input,
      id: 'direct-too-big',
      content: new Uint8Array(DEVICE_MEDIA_DIRECT_UPLOAD_MAX + 1),
    });
    await expectStatus(413, send(tooBig, 'oversize'));
    await expectStatus(204, galleryRequest('/device-media/upload/' + tooBig.id, 'DELETE'));
    await expectStatus(409, send(tooBig, 'canceled'));
    expect((await openUpload(input)).components[0].bytesReceived).toBe(0);
    for (let retry = 0; retry < 2; retry++) {
      expect(await expectJson(201, send(session, content))).toMatchObject({ bytesReceived: content.length });
    }
    const { mediaId } = await expectJson(201, finalizeUpload(session.id));
    const stored = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
    expect(hash(await readFile(join(tempDir, 'storage', stored.path)))).toBe(hash(content));
    const changedInput = { ...input, id: 'direct-changed', filename: 'direct-changed.jpg', content: 'expected' };
    const changed = await openUpload(changedInput);
    await expectStatus(201, send(changed, 'modified'));
    await expectStatus(409, finalizeUpload(changed.id));
    expect(await prisma.deviceMediaReceipt.count({ where: { assetId: 'direct-changed' } })).toBe(0);
    expect((await openUpload(changedInput)).components[0].bytesReceived).toBe(0);
    await expectStatus(201, send(changed, changedInput.content));
    expect(await (await finalizeUpload(changed.id)).json()).toMatchObject({ outcome: 'committed' });
  });

  it('resumes a disconnected direct upload at the persisted byte offset', async () => {
    const content = Buffer.alloc(96 * 1024, 37);
    const input = { id: 'disconnect', filename: 'interrupted.jpg', content };
    const session = await openUpload(input);
    const component = session.components[0];
    const prefix = content.subarray(0, 32 * 1024);
    const upload = request(baseUrl + '/api/gallery/device-media/upload/' + session.id + '/components/' + component.id, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/octet-stream',
        'Content-Length': content.length,
      },
    });
    upload.on('error', () => {}); // The client deliberately closes its socket mid-body.
    try {
      upload.write(prefix);
      const file = join(stagingRoot(session.id), '0-' + component.id);
      await vi.waitFor(async () => expect((await stat(file)).size).toBe(prefix.length));
    } finally {
      upload.destroy();
    }
    await vi.waitFor(async () => expect((await openUpload(input)).components[0].bytesReceived).toBe(prefix.length));
    await expectStatus(201, sendUploadChunk(session.id, component.id, prefix.length, content.subarray(prefix.length)));
    expect(await (await finalizeUpload(session.id)).json()).toMatchObject({ outcome: 'committed' });
  });

  it('resets only the damaged component if a partially uploaded file disappears', async () => {
    const input = {
      id: 'missing-part',
      filename: 'missing-part.jpg',
      content: 'main for missing part',
      companion: { filename: 'missing-part.mov', content: 'companion', role: 'paired-video' },
    };
    const {
      id,
      components: [main, video],
    } = await openUpload(input);
    await expectStatus(201, sendUploadChunk(id, main.id, 0, input.content));
    await expectStatus(201, sendUploadChunk(id, video.id, 0, 'com'));
    await rm(join(stagingRoot(id), '1-' + video.id));
    await expectStatus(409, sendUploadChunk(id, video.id, 3, 'panion'));
    expect((await openUpload(input)).components.map((part) => part.bytesReceived)).toEqual([input.content.length, 0]);
    await expectStatus(201, sendUploadChunk(id, video.id, 0, input.companion.content));
    expect(await (await finalizeUpload(id)).json()).toMatchObject({ outcome: 'committed' });
  });

  it('verifies repeated batches without rewriting unchanged receipts', async () => {
    const prepare = (main: string) => backedUpPhoto(main, 'repeat');
    const ready = [await prepare('ready one'), await prepare('ready two')];
    const missing = await prepare('unavailable binding');
    const trashed = await prepare('trashed binding');
    await rm(join(tempDir, 'storage', missing.media.path));
    await deviceMedia.markTrashed([trashed.media.id]);
    const items = [...ready, missing, trashed];
    const assets = items.map(({ asset }) => asset);
    const receipts = () =>
      prisma.deviceMediaReceipt.findMany({
        where: { id: { in: items.map(({ receipt }) => receipt.id) } },
        orderBy: { id: 'asc' },
      });
    const before = await receipts();
    for (const batch of [assets, [...assets].reverse()]) {
      const { results } = await expectJson(201, requestCheck(batch));
      expect(results).toMatchObject(
        batch.map((asset) => ({
          assetId: asset.assetId,
          status: asset === missing.asset ? 'unknown' : asset === trashed.asset ? 'in-server-trash' : 'on-server',
        }))
      );
      expect(await receipts()).toEqual(before);
    }
  });

  it('keeps unavailable matches isolated from new photos in either order and across sources', async () => {
    const media = await createMedia({ main: 'unavailable original' });
    await prisma.mediaFile.update({ where: { id: media.files[0].id }, data: { available: false } });
    const a = { sourceId: 'camera', assetId: 'unavailable', components: manifestFor('unavailable original') };
    const b = { sourceId: 'camera', assetId: 'unrelated', components: manifestFor('unrelated new photo') };
    const duplicate = { ...a, sourceId: 'album' };
    await expectIndependentChecks(
      [a, duplicate, b],
      [
        { status: 'unknown', verifiedComponents: 0 },
        { status: 'unknown', verifiedComponents: 0 },
        { status: 'local-only', verifiedComponents: 0 },
      ]
    );
    expect((await requestCheck([a, a])).status).toBe(400);
    const started = await startUpload({ id: b.assetId, filename: 'unrelated.jpg', content: 'unrelated new photo' });
    expect(await started.json()).toMatchObject({ outcome: 'upload' });
  });

  it('distinguishes overlapping manifests by role and requires the whole pair on one candidate', async () => {
    const main = 'overlap main';
    const video = 'overlap video';
    const pair = await createMedia({ main, pairedVideo: video });
    const exact = { sourceId: 'camera', assetId: 'pair', components: manifestFor(main, video) };
    const repeated = { ...exact, sourceId: 'album', components: [...exact.components].reverse() };
    const partial = { ...exact, assetId: 'partial', components: manifestFor('another photo', video) };
    const wrongRole = { ...exact, assetId: 'wrong-role', components: manifestFor(video) };
    const match = { status: 'on-server', verifiedComponents: 2, mediaId: pair.id } as const;
    const incomplete = { status: 'partially-backed-up', verifiedComponents: 1, mediaId: pair.id } as const;
    await expectIndependentChecks(
      [partial, exact, wrongRole, repeated],
      [incomplete, match, { status: 'local-only', verifiedComponents: 0 }, match]
    );

    const companion = pair.files.find((file) => file.role === 'paired-video')!;
    const path = join(tempDir, 'storage', companion.path);
    await writeFile(path, video.slice(1));
    await expectIndependentChecks([exact, partial], [incomplete, { status: 'unknown', verifiedComponents: 0 }]);
    await rm(path);
    await expectIndependentChecks([partial, exact], [{ status: 'unknown', verifiedComponents: 0 }, incomplete]);
  });

  it('bounds batches and only matches complete manifests in the personal shelf without a receipt', async () => {
    const main = 'shared main bytes';
    const companion = 'shared companion bytes';
    const personal = await createMedia({ main, pairedVideo: companion });
    const other = await prisma.user.create({
      data: { email: 'other-shared@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const shared = await prisma.shelf.create({
      data: {
        name: 'Readable shared shelf',
        ownerId: other.id,
        members: { create: { userId, access: 'read' } },
      },
      select: { id: true },
    });
    const sharedMedia = await createMedia({
      shelfId: shared.id,
      ownerId: other.id,
      main: 'shared-only',
      pairedVideo: 'shared-only-pair',
    });
    const sharedManifest = manifestFor('shared-only', 'shared-only-pair');
    await deviceMedia.commitReceipt({
      userId: other.id,
      installationId: 'other',
      sourceId: 'camera',
      assetId: 'shared-only',
      mediaId: sharedMedia.id,
      manifest: sharedManifest,
    });

    await expectIndependentChecks(
      [
        { sourceId: 'camera', assetId: 'exact', components: manifestFor(main, companion) },
        { sourceId: 'camera', assetId: 'partial', components: manifestFor(main, 'different companion') },
        { sourceId: 'camera', assetId: 'shared-only', components: sharedManifest },
      ],
      [
        { status: 'on-server', verifiedComponents: 2, mediaId: personal.id },
        { status: 'partially-backed-up', verifiedComponents: 1, mediaId: personal.id },
        { status: 'local-only', verifiedComponents: 0 },
      ]
    );

    const tooMany = await requestCheck(
      Array.from({ length: 101 }, (_, index) => ({
        sourceId: 'camera',
        assetId: String(index),
        components: manifestFor(`asset-${index}`),
      }))
    );
    expect(tooMany.status).toBe(400);
  });

  it('verifies moved media only through an accessible account receipt without exposing a shelf', async () => {
    const movedOwner = await prisma.user.create({
      data: { email: 'moved-owner@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const movedShelf = await prisma.shelf.create({
      data: { name: 'Inaccessible destination', ownerId: movedOwner.id },
      select: { id: true },
    });
    const moved = await createMedia({ shelfId: movedShelf.id, ownerId: movedOwner.id, main: 'moved bytes' });
    await deviceMedia.commitReceipt({
      userId,
      installationId: 'old-installation',
      sourceId: 'camera',
      assetId: 'moved',
      manifest: manifestFor('moved bytes'),
      mediaId: moved.id,
    });

    const asset = { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') };
    const inaccessible = await requestCheck([asset]);
    const inaccessibleBody = await inaccessible.json();
    expect(inaccessibleBody).toMatchObject({ results: [{ status: 'unknown' }] });
    expect(JSON.stringify(inaccessibleBody)).not.toContain(movedShelf.id);
    expect(JSON.stringify(inaccessibleBody)).not.toContain(moved.path);

    await prisma.shelfMember.create({ data: { shelfId: movedShelf.id, userId, access: 'read' } });
    const accessible = await requestCheck([asset]);
    expect(await accessible.json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: moved.id }],
    });
  });

  it('pairs a phone backup only after verified local move cleanup and keeps Personal excluded', async () => {
    const owner = await prisma.user.create({
      data: { email: 'family-owner@example.test', password: 'unused', role: 'user' },
    });
    const shelf = await prisma.shelf.create({
      data: { name: 'Family', ownerId: owner.id, members: { create: { userId, access: 'edit' } } },
    });
    const input = {
      id: 'moved-backup',
      filename: 'moved.jpg',
      content: 'phone photo',
      companion: { filename: 'moved.mov', role: 'paired-video', content: 'phone video' },
    };
    const { mediaId, receiptId } = await commitUpload(input);
    const asset = {
      sourceId: 'camera',
      assetId: input.id,
      components: manifestFor(input.content, input.companion.content),
    };
    const check = async () => (await (await requestCheck([asset], 'installation-' + input.id)).json()).results[0];
    const { id, ticket, signature } = await prepareMove(mediaId, shelf.id);
    await transferStep('complete', { ticket, signature: 'A'.repeat(86) }, 409);
    expect(await check()).toMatchObject({ status: 'on-server', mediaId });
    expect(await check()).not.toHaveProperty('movedTo');
    await transferStep('complete', { ticket, signature });
    const movedTo = { mediaId: id, shelfId: shelf.id, contentVersion: expect.stringMatching(/^[\w-]{43}$/) };
    expect(await check()).toMatchObject({ status: 'in-server-trash', mediaId, receiptId, movedTo });
    expect(await (await startUpload({ ...input, id: 'moved-background' })).json()).toMatchObject({
      errorKey: 'api.deviceMediaBackupAgainRequired',
    });
    await changePhoto(id, 'trash');
    expect(await check()).not.toHaveProperty('movedTo');
    await changePhoto(id, 'restore');
    expect(await check()).toMatchObject({ movedTo });
    const membership = { shelfId: shelf.id, userId };
    await prisma.shelfMember.delete({ where: { shelfId_userId: membership } });
    expect(JSON.stringify(await check())).not.toContain(shelf.id);
    expect(await check()).not.toHaveProperty('movedTo');
    await prisma.shelfMember.create({ data: { ...membership, access: 'read' } });
    expect(await check()).toMatchObject({ movedTo });
    const video = await prisma.mediaFile.findFirstOrThrow({ where: { mediaId: id, role: 'paired-video' } });
    const path = join(tempDir, 'storage', video.path);
    await writeFile(path, 'other video');
    expect(await check()).not.toHaveProperty('movedTo');
    await rm(path);
    expect(await check()).not.toHaveProperty('movedTo');
    await writeFile(path, input.companion.content);
    expect(await check()).toMatchObject({ movedTo });
    await changePhoto(mediaId, 'purge');
    expect(await check()).toMatchObject({ status: 'deleted-on-server', movedTo });
    const again = await commitUpload({ ...input, id: 'moved-manual', allowDeletionOverride: true });
    expect(await check()).toMatchObject({ status: 'on-server', mediaId: again.mediaId });
    expect(await check()).not.toHaveProperty('movedTo');
    await prisma.shelfMember.update({ where: { shelfId_userId: membership }, data: { access: 'admin' } });
    await changePhoto(id, 'trash');
    await changePhoto(id, 'purge');
    expect(await check()).toMatchObject({ status: 'on-server', mediaId: again.mediaId });
    expect(await (await startUpload({ ...input, id: 'after-purge' })).json()).toMatchObject({
      outcome: 'committed',
      mediaId: again.mediaId,
    });
  });

  it('follows consecutive verified moves and forgets a purged destination without restarting sync', async () => {
    const input = { id: 'moved-twice', filename: 'twice.jpg', content: 'moved twice' };
    const { mediaId, receiptId } = await commitUpload(input);
    const asset = { sourceId: 'camera', assetId: input.id, components: manifestFor(input.content) };
    const check = async () => (await (await requestCheck([asset])).json()).results[0];
    let current = mediaId;
    for (const name of ['Friends', 'Trip']) {
      const shelf = await prisma.shelf.create({ data: { name, ownerId: userId } });
      const { id, ticket, signature } = await prepareMove(current, shelf.id);
      await transferStep('complete', { ticket, signature });
      await changePhoto(current, 'purge');
      expect(await check()).toMatchObject({ status: 'deleted-on-server', movedTo: { mediaId: id, shelfId: shelf.id } });
      current = id;
    }
    await changePhoto(current, 'trash');
    await changePhoto(current, 'purge');
    expect(await prisma.deviceMediaReceipt.findUniqueOrThrow({ where: { id: receiptId } })).toMatchObject({
      movedToId: null,
      movedToShelfId: null,
      movedToVersion: null,
    });
    expect(await check()).not.toHaveProperty('movedTo');
    expect(await (await startUpload({ ...input, id: 'after-last-purge' })).json()).toMatchObject({
      errorKey: 'api.deviceMediaBackupAgainRequired',
    });
  });

  it('keeps an explicit new backup when the old Personal original is later purged', async () => {
    const input = { id: 'chosen', filename: 'chosen.jpg', content: 'chosen again' };
    const { media, asset } = await backedUpPhoto(input.content, 'installation-chosen', input.id);
    await changePhoto(media.id, 'trash');
    const again = await commitUpload({ ...input, allowDeletionOverride: true });
    await changePhoto(media.id, 'purge');
    expect(await (await requestCheck([asset])).json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: again.mediaId }],
    });
  });

  it('never applies a personal Trash receipt to a matching shared photo during a check', async () => {
    const main = 'private trash and shared copy';
    const { media, receipt, asset } = await backedUpPhoto(main, 'private-trash');
    await changePhoto(media.id, 'trash');
    await prisma.media.delete({ where: { id: media.id } });
    const owner = await prisma.user.create({
      data: { email: 'shared-copy@example.test', password: 'unused', role: 'user' },
    });
    const shelf = await prisma.shelf.create({ data: { name: 'Shared', ownerId: owner.id } });
    await prisma.shelfMember.create({ data: { shelfId: shelf.id, userId, access: 'read' } });
    const copy = await createMedia({ shelfId: shelf.id, ownerId: owner.id, main });
    const body = await (await requestCheck([asset])).json();
    expect(body.results[0].status).toBe('in-server-trash');
    expect(body.results[0]).not.toHaveProperty('mediaId');
    expect(await prisma.media.findUnique({ where: { id: copy.id } })).toMatchObject({ deletedAt: null });
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: media.id,
    });
  });

  it('preserves receipt lifecycle through Trash, purge, and recreated index rows', async () => {
    const main = 'trash and purge';
    const { media, receipt, asset } = await backedUpPhoto(main, 'device', 'lifecycle');
    const manifest = asset.components;
    const marker = { userId, manifestKey: receipt.manifestKey };
    await changePhoto(media.id, 'trash');
    expect(await requestCheck([asset]).then((r) => r.json())).toMatchObject({
      results: [{ status: 'in-server-trash', receiptId: receipt.id }],
    });

    await changePhoto(media.id, 'purge');
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      state: 'purged',
      mediaId: media.id,
    });
    expect(await prisma.deviceMediaDeletionMarker.count({ where: marker })).toBe(1);
    await expect(stat(join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`))).rejects.toThrow();

    const recreated = await recreateIndex(media, false);
    expect(recreated.id).not.toBe(media.id);
    expect(
      await requestCheck([{ sourceId: 'new-install', assetId: 'same', components: manifest }]).then((r) => r.json())
    ).toMatchObject({ results: [{ status: 'deleted-on-server' }] });

    const retry = {
      userId,
      installationId: 'new-install',
      sourceId: 'camera',
      assetId: 'retry',
      manifest,
      mediaId: recreated.id,
    };
    await expect(deviceMedia.commitReceipt(retry)).rejects.toThrow();
    expect(await prisma.deviceMediaDeletionMarker.count({ where: marker })).toBe(1);
    await deviceMedia.commitReceipt({ ...retry, allowDeletionOverride: true });
    expect(await prisma.deviceMediaDeletionMarker.count({ where: marker })).toBe(0);
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      state: 'active',
      mediaId: recreated.id,
      creationKey: null,
    });
  });

  it('keeps reset gaps Unknown and rebinds only a unique freshly verified manifest', async () => {
    const main = 'reset-safe bytes';
    const { media: original, receipt, asset } = await backedUpPhoto(main, 'reset-device', 'reset-safe');
    await prisma.media.delete({ where: { id: original.id } });

    const gap = await requestCheck([asset]);
    expect(await gap.json()).toMatchObject({ results: [{ status: 'unknown' }] });

    const recreated = await recreateIndex(original, true);
    const rebound = await requestCheck([asset]);
    expect(await rebound.json()).toMatchObject({ results: [{ status: 'on-server', mediaId: recreated.id }] });
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: recreated.id,
    });

    await prisma.deviceMediaReceipt.update({
      where: { id: receipt.id },
      data: { mediaId: 'missing-index-id' },
    });
    await createMedia({ main });
    const fresh = { sourceId: 'camera', assetId: 'fresh', components: manifestFor('fresh after reset') };
    await expectIndependentChecks(
      [asset, fresh],
      [
        { status: 'unknown', verifiedComponents: 0 },
        { status: 'local-only', verifiedComponents: 0 },
      ]
    );
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: 'missing-index-id',
    });
  });

  it('rebinds a trashed receipt after an index reset only to a unique, rehashed match', async () => {
    const main = 'strict original';
    const { media: original, receipt } = await backedUpPhoto(main, 'strict-reset', 'strict');
    await deviceMedia.markTrashed([original.id]);
    await prisma.media.delete({ where: { id: original.id } });
    const recreated = await createMedia({ main });
    const path = join(tempDir, 'storage', recreated.path);
    const binding = () => prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } });
    await writeFile(path, 'x'.repeat(main.length));
    await deviceMedia.reconcileAfterIndexReset();
    expect(await binding()).toMatchObject({ state: 'trashed', mediaId: original.id });
    await writeFile(path, main);
    const duplicate = await createMedia({ main });
    await deviceMedia.reconcileAfterIndexReset();
    expect(await binding()).toMatchObject({ state: 'trashed', mediaId: original.id });
    await prisma.media.delete({ where: { id: duplicate.id } });
    await deviceMedia.reconcileAfterIndexReset();
    expect(await binding()).toMatchObject({ state: 'trashed', mediaId: recreated.id });
  });

  it('rechecks same-size edits since indexing and never issues a receipt from size alone', async () => {
    const main = 'same length old';
    const replacement = 'same length new';
    expect(Buffer.byteLength(main)).toBe(Buffer.byteLength(replacement));
    const { media, asset } = await backedUpPhoto(main, 'changed-device', 'changed');
    const storedPath = join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`);
    const check = () => requestCheck([asset], 'changed-device');
    await writeFile(storedPath, replacement);
    const later = new Date(Date.now() + 60_000);
    await utimes(storedPath, later, later);
    expect(await (await check()).json()).toMatchObject({
      results: [{ status: 'unknown', verifiedComponents: 0 }],
    });
    await utimes(storedPath, 1, 1);
    expect(await (await check()).json()).toMatchObject({
      results: [{ status: 'unknown', verifiedComponents: 0 }],
    });
    const started = await startUpload({ id: 'existing-stat-match', filename: 'same-size.jpg', content: main });
    expect(await started.json()).toMatchObject({ outcome: 'blocked', errorKey: 'api.deviceMediaBackupUnverifiable' });

    await writeFile(storedPath, replacement.slice(1));
    expect(await (await check()).json()).toMatchObject({ results: [{ status: 'unknown', verifiedComponents: 0 }] });
    await rm(storedPath);
    expect(await (await check()).json()).toMatchObject({ results: [{ status: 'unknown', verifiedComponents: 0 }] });
  });

  it('reuses one verified physical manifest across duplicate source observations and installations', async () => {
    const main = 'one physical copy';
    const { media, receipt } = await backedUpPhoto(main, 'first-installation', 'first-location');
    const asset = { sourceId: 'downloads', assetId: 'second-location', components: manifestFor(main) };
    const expected = { status: 'on-server', mediaId: media.id, receiptId: receipt.id, verifiedComponents: 1 } as const;
    await expectIndependentChecks([asset, { ...asset, sourceId: 'camera' }], [expected, expected]);
    expect(await readFile(join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`), 'utf8')).toBe(main);
  });

  it('returns the original creation key on retry only for the verified observation that created the copy', async () => {
    const content = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'lime' } })
      .jpeg()
      .toBuffer();
    const input = { id: 'lost-commit', filename: 'lost-commit.jpg', content };
    const creationKey = hash('first run');
    const session = await stageUpload(input);
    const committed = await (await finalizeUpload(session, { creationKey })).json();
    expect(committed).toMatchObject({ outcome: 'committed', creationKey });
    expect(await (await startUpload(input)).json()).toEqual(committed);
    expect(await (await finalizeUpload(session, { creationKey: hash('retry') })).json()).toEqual(committed);

    const asset = { sourceId: 'camera', assetId: input.id, components: manifestFor(input.content) };
    const installation = 'installation-' + input.id;
    const checked = await (await requestCheck([asset, { ...asset, assetId: 'another' }], installation)).json();
    expect(checked.results[0]).toMatchObject({ status: 'on-server', verifiedComponents: 1, creationKey });
    expect(checked.results[1]).not.toHaveProperty('creationKey');
    expect((await (await requestCheck([asset])).json()).results[0]).not.toHaveProperty('creationKey');
    const pair = { ...asset, components: manifestFor(input.content, 'missing companion') };
    expect((await (await requestCheck([pair], installation)).json()).results[0]).not.toHaveProperty('creationKey');
    expect(await prisma.media.count({ where: { files: { some: { hash: hash(input.content) } } } })).toBe(1);
    expect(await prisma.deviceMediaReceipt.count({ where: { mediaId: committed.mediaId, state: 'active' } })).toBe(1);
  });

  it('refuses to replay an old success after an original changes or goes to Trash', async () => {
    const input = { id: 'stale-reply', filename: 'stale-reply.jpg', content: 'old bytes' };
    const { mediaId, sessionId } = await commitUpload(input);
    const row = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
    const file = join(tempDir, 'storage', row.path);
    await writeFile(file, 'new bytes');
    await utimes(file, 1, 1);
    await expectStatus(409, finalizeUpload(sessionId));
    await writeFile(file, input.content);
    await changePhoto(mediaId, 'trash');
    await expectStatus(409, startUpload(input));
    await expectStatus(409, finalizeUpload(sessionId));
    await changePhoto(mediaId, 'restore');
    expect(await (await startUpload(input)).json()).toMatchObject({ outcome: 'committed', mediaId });
  });

  it('does not credit a run for content that appeared between start and finalize', async () => {
    const input = { id: 'concurrent-match', filename: 'concurrent.jpg', content: 'concurrent existing bytes' };
    const session = await stageUpload(input);
    const media = await createMedia({ main: input.content });
    const result = await (await finalizeUpload(session, { creationKey: hash('second run') })).json();
    expect(result).toMatchObject({ outcome: 'committed', mediaId: media.id, creationKey: null });
    expect(await (await startUpload(input)).json()).toEqual(result);
    expect(await prisma.media.count({ where: { files: { some: { hash: hash(input.content) } } } })).toBe(1);
    expect(await prisma.deviceMediaReceipt.count({ where: { mediaId: media.id, state: 'active' } })).toBe(1);
  });

  it('resumes acknowledged chunks and deduplicates complete manifests with separate receipts and placement', async () => {
    const main = 'resumable original';
    const session = await openUpload({
      id: 'resumable-first',
      filename: 'resumable.jpg',
      content: main,
      sourceId: 'camera',
      assetId: 'resumable',
      capturedAt: '2024-02-03T12:00:00.000Z',
    });
    const firstChunk = main.slice(0, 5);
    const componentId = session.components[0].id;
    const first = () => sendUploadChunk(session.id, componentId, 0, firstChunk);
    for (const response of await Promise.all([first(), first()])) {
      expect(await response.json()).toMatchObject({ bytesReceived: firstChunk.length });
    }
    await appendFile(join(stagingRoot(session.id), `0-${componentId}`), 'unacked');
    const second = await sendUploadChunk(
      session.id,
      session.components[0].id,
      firstChunk.length,
      main.slice(firstChunk.length)
    );
    expect(second.status).toBe(201);
    const finalized = await finalizeUpload(session.id);
    expect(await finalized.json()).toMatchObject({ outcome: 'committed' });

    const committed = await prisma.media.findFirstOrThrow({
      where: { shelfId: personalShelfId, files: { some: { hash: hash(main) } } },
      include: { files: true },
    });
    expect(committed.path).toContain(`${personalShelfId}/_media/2024/02/`);
    expect(await readFile(join(tempDir, 'storage', ...committed.files[0].path.split('/')), 'utf8')).toBe(main);

    const album = await createAlbum('Uploads');
    const duplicate = await startUpload({
      id: 'resumable-second',
      filename: 'duplicate-name.jpg',
      content: main,
      sourceId: 'downloads',
      assetId: 'other-location',
      albumId: album.id,
      capturedAt: '2024-02-03T12:00:00.000Z',
    });
    const duplicateBody = await duplicate.json();
    expect(duplicateBody).toMatchObject({
      outcome: 'committed',
      mediaId: committed.id,
      placement: 'placed',
    });
    expect(
      await prisma.deviceMediaReceipt.count({
        where: { userId, manifestKey: { not: '' } },
      })
    ).toBeGreaterThan(1);
    expect(await prisma.album.findUnique({ where: { id: album.id }, select: { media: true } })).toMatchObject({
      media: [{ id: committed.id }],
    });
    const lookup = (photoIds: string[]) => galleryRequest(`/album/${album.id}/sync-membership`, 'POST', { photoIds });
    expect(await (await lookup([])).json()).toEqual({ available: true, photoIds: [] });
    expect(await (await lookup([committed.id, 'not-in-album'])).json()).toEqual({
      available: true,
      photoIds: [committed.id],
    });
    expect((await lookup(Array(101).fill(committed.id))).status).toBe(400);
    await prisma.album.update({ where: { id: album.id }, data: { deletedAt: new Date() } });
    expect(await (await lookup([committed.id])).json()).toEqual({ available: false, photoIds: [] });

    const { result: pairedResult } = await commitUpload({
      id: 'same-main-different-pair',
      filename: 'same-main-pair.jpg',
      content: main,
      sourceId: 'camera',
      assetId: 'same-main-different-pair',
      companion: {
        filename: 'same-main-pair.mov',
        content: 'different companion',
        role: 'paired-video',
      },
      capturedAt: '2024-02-03T12:00:00.000Z',
    });
    expect(pairedResult.mediaId).not.toBe(committed.id);
  });

  it('commits simultaneous copies of a single manifest once with a receipt per source', async () => {
    const content = 'same content on two devices';
    const sessions = await Promise.all(
      ['one', 'two'].map((suffix) =>
        stageUpload({ id: 'parallel-duplicate-' + suffix, filename: 'duplicate-' + suffix + '.jpg', content })
      )
    );
    const results = await Promise.all(sessions.map((id) => expectJson(201, finalizeUpload(id))));
    expect(results[0].outcome).toBe('committed');
    expect(results[1]).toMatchObject({ outcome: 'committed', mediaId: results[0].mediaId });
    expect(results[0].receiptId).not.toBe(results[1].receiptId);
    expect(await prisma.media.count({ where: { shelfId: personalShelfId, hash: hash(content) } })).toBe(1);
  });

  it('commits three independent uploads concurrently to one account and album exactly once', async () => {
    const album = await createAlbum('Concurrent uploads');
    const contents = ['concurrent one', 'concurrent two', 'concurrent three'];
    const sessions = await Promise.all(
      contents.map(async (content, index) => {
        const id = `parallel-${index}`;
        return stageUpload({ id, filename: `${id}.jpg`, content, albumId: album.id }, 5);
      })
    );
    const responses = await Promise.all(sessions.map((id) => finalizeUpload(id)));
    const results = await Promise.all(responses.map((response) => response.json()));
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201]);
    for (const [index, result] of results.entries()) {
      expect(result).toMatchObject({ outcome: 'committed', placement: 'placed' });
      expect(await (await finalizeUpload(sessions[index])).json()).toEqual(result);
      const media = await prisma.media.findMany({
        where: { ownerId: userId, shelfId: personalShelfId, hash: hash(contents[index]) },
        include: { albums: true, files: true },
      });
      expect(media).toMatchObject([{ id: result.mediaId, albums: [{ id: album.id }] }]);
      expect(
        await prisma.deviceMediaReceipt.findMany({ where: { userId, assetId: `parallel-${index}` } })
      ).toMatchObject([{ id: result.receiptId, mediaId: result.mediaId, state: 'active' }]);
      const original = join(tempDir, 'storage', ...media[0].files[0].path.split('/'));
      expect(await readFile(original, 'utf8')).toBe(contents[index]);
    }
  });

  it('preserves unrelated files when a companion copy fails during replacement', async () => {
    const asset = { filename: 'occupied.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
    const original = 'original image';
    const { mediaId } = await commitUpload({ ...asset, id: 'occupied', content: original });
    const media = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
    const path = join(tempDir, 'storage', media.path);
    const companion = { filename: 'occupied.mov', role: 'paired-video', content: 'new motion' };
    const occupied = join(dirname(path), companion.filename);
    await writeFile(occupied, 'unrelated video', { flag: 'wx' });
    const input = { ...asset, id: 'occupied-replace', content: 'new image', companion };
    const { sessionId, collision } = await expectCollision(input);

    const replacement = await finalizeUpload(sessionId, { conflict: 'replace', collisionVersion: collision.version });
    expect(replacement.ok).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(original);
    expect(await readFile(occupied, 'utf8')).toBe('unrelated video');
  });

  it('keeps a sidecar changed outside the Gallery after a collision', async () => {
    const asset = { filename: 'edited.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
    const companion = { filename: 'edited.mov', role: 'paired-video', content: 'initial video' };
    const old = await commitUpload({ ...asset, id: 'edited-old', content: 'initial image', companion });
    const { sessionId, collision } = await expectCollision({ ...asset, id: 'edited-new', content: 'edited image' });
    const media = await prisma.media.findUniqueOrThrow({ where: { id: old.mediaId } });
    const path = join(tempDir, 'storage', media.path);
    const video = join(dirname(path), companion.filename);
    await writeFile(video, 'external edit');
    await expectStatus(409, finalizeUpload(sessionId, { conflict: 'replace', collisionVersion: collision.version }));
    expect(await readFile(path, 'utf8')).toBe('initial image');
    expect(await readFile(video, 'utf8')).toBe('external edit');
    expect((await readdir(dirname(path))).some((name) => name.includes(sessionId))).toBe(false);
  });

  it.each(['copy', 'move', 'publish', 'commit'])(
    'recovers the whole replacement after process termination during %s',
    async (phase) => {
      const stem = `restart-${phase}`;
      const album = await createAlbum(stem);
      const asset = (version: string): UploadInput => ({
        id: `${stem}-${version}`,
        filename: stem + '.jpg',
        capturedAt: '2024-06-07T12:00:00.000Z',
        content: `${stem} ${version} image`,
        companion: { filename: stem + '.mov', role: 'paired-video', content: `${stem} ${version} video` },
      });
      const old = asset('old');
      const next = asset('new');
      const previous = await commitUpload({ ...old, albumId: album.id });
      const { sessionId, collision } = await expectCollision(next);
      const session = () => prisma.deviceMediaUploadSession.findUniqueOrThrow({ where: { id: sessionId } });
      const directory = join(tempDir, 'storage', personalShelfId, '_media', '2024', '06');
      const scratch = async () => (await readdir(directory)).filter((name) => name.includes(sessionId));
      const committed = phase === 'commit';
      runReplacementProcess(phase, sessionId, collision.version);
      expect((await session()).replacementOriginals).toHaveLength(2);
      expect((await scratch()).length).toBeGreaterThan(0);

      if (phase === 'publish') {
        // Another writer created a byte-identical companion. Restore the main file and keep the backup.
        const occupied = join(directory, next.companion!.filename);
        await writeFile(occupied, next.companion!.content, { flag: 'wx' });
        using log = vi.spyOn(Logger.prototype, 'error');
        await deviceMediaUpload.cleanupExpiredUploads(new Date('2100-01-01'));
        expect(log.mock.calls.some(([message]) => String(message).includes(sessionId))).toBe(true);
        expect(await readFile(occupied, 'utf8')).toBe(next.companion!.content);
        expect(await readFile(join(directory, old.filename), 'utf8')).toBe(old.content);
        expect((await session()).replacementStemKey).toBeTruthy();
        expect((await stat(stagingRoot(sessionId))).isDirectory()).toBe(true);
        await expectStatus(503, finalizeUpload(sessionId, { conflict: 'skip' }));
        await rm(occupied);
      }

      runReplacementProcess('restart');
      expect(await scratch()).toEqual([]);
      expect(await session()).toMatchObject({
        status: committed ? 'committed' : 'collision',
        replacementStemKey: null,
        replacementOriginals: [],
        replacementTargets: [],
      });
      await deviceMediaUpload.cleanupExpiredUploads();
      const expected = committed ? next : old;
      const media = await prisma.media.findUniqueOrThrow({
        where: { id: committed ? (await session()).mediaId! : previous.mediaId },
        include: { files: true, albums: true },
      });
      expect(media.albums.map(({ id }) => id)).toEqual([album.id]);
      expect(media.hash).toBe(hash(expected.content));
      expect(media.files).toHaveLength(2);
      for (const { filename, content } of uploadParts(expected)) {
        expect(await readFile(join(directory, filename), 'utf8')).toBe(content);
        expect(media.files.find((file) => file.originalName === filename)?.hash).toBe(hash(content));
      }
      expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: previous.receiptId } })).toMatchObject({
        state: committed ? 'purged' : 'active',
      });
      expect(await prisma.deviceMediaReceipt.findMany({ where: { assetId: next.id } })).toMatchObject(
        committed ? [{ state: 'active', mediaId: media.id }] : []
      );
      expect(fs.existsSync(stagingRoot(sessionId))).toBe(!committed);
      const retry = await finalizeUpload(sessionId, { conflict: 'replace', collisionVersion: collision.version });
      expect(await retry.json()).toMatchObject({ outcome: 'committed', ...(committed && { mediaId: media.id }) });
      expect(await prisma.deviceMediaReceipt.count({ where: { assetId: next.id } })).toBe(1);
    },
    60_000
  );

  it.each(['copy', 'publish'])('rolls back a disk-full error during replacement %s', async (phase) => {
    const id = `disk-full-${phase}`;
    const asset = { filename: id + '.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
    const old = await commitUpload({ ...asset, id, content: id + ' old' });
    const input = { ...asset, id: id + '-new', content: id + ' new' };
    const { sessionId, collision } = await expectCollision(input);
    const replace = { conflict: 'replace' as const, collisionVersion: collision.version };
    const error = Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    const link = fs.promises.link;
    const fault =
      phase === 'copy'
        ? vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (_, to) => {
            await writeFile(to, 'partial', { flag: 'wx' });
            throw error;
          })
        : vi.spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
            if (String(from).includes(`${sessionId}-new-`)) throw error;
            await link(from, to);
          });
    try {
      expect((await finalizeUpload(sessionId, replace)).ok).toBe(false);
      expect(fault).toHaveBeenCalled();
    } finally {
      fault.mockRestore();
    }
    const stored = await prisma.media.findUniqueOrThrow({ where: { id: old.mediaId } });
    const path = join(tempDir, 'storage', stored.path);
    expect(await readFile(path, 'utf8')).toBe(id + ' old');
    expect((await readdir(dirname(path))).some((name) => name.includes(sessionId))).toBe(false);
    expect(await (await finalizeUpload(sessionId, replace)).json()).toMatchObject({ outcome: 'committed' });
    expect(await readFile(path, 'utf8')).toBe(input.content);
  });

  it('bounds serialization retries, rolls back a replacement and resumes from acknowledged bytes', async () => {
    const filename = 'contended.jpg';
    const capturedAt = '2024-06-07T12:00:00.000Z';
    const original = 'original before contention';
    const { mediaId } = await commitUpload({ id: 'before-contention', filename, capturedAt, content: original });
    const previous = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
    const path = join(tempDir, 'storage', ...previous.path.split('/'));
    const input = { id: 'contended', filename, capturedAt, content: 'replacement after contention' };
    const { sessionId, collision } = await expectCollision(input);
    const replace = { conflict: 'replace', collisionVersion: collision.version };

    // Fail the last write after media and receipt changes. Sequence increments survive rollback.
    await prisma.$executeRaw`CREATE SEQUENCE commit_attempts`;
    await prisma.$executeRaw`
      CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('commit_attempts') <= 6 THEN
          RAISE serialization_failure;
        END IF;
        RETURN NEW;
      END $$`;
    await prisma.$executeRaw`
      CREATE TRIGGER fail_commit BEFORE UPDATE ON "DeviceMediaUploadSession"
      FOR EACH ROW WHEN (NEW."clientUploadId" = 'contended' AND NEW.status = 'committed')
      EXECUTE FUNCTION fail_commit()`;
    onTestFinished(async () => {
      await prisma.$executeRaw`DROP FUNCTION fail_commit() CASCADE`;
      await prisma.$executeRaw`DROP SEQUENCE commit_attempts`;
    });

    const busy = await finalizeUpload(sessionId, replace);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toMatchObject({ message: 'api.deviceMediaUploadBusy' });
    expect(await prisma.$queryRaw`SELECT last_value FROM commit_attempts`).toEqual([{ last_value: 5n }]);
    expect(await readFile(path, 'utf8')).toBe(original);
    expect(await prisma.deviceMediaReceipt.findFirst({ where: { userId, mediaId } })).toMatchObject({
      state: 'active',
    });
    expect(await prisma.media.count({ where: { hash: hash(input.content) } })).toBe(0);
    expect(await (await startUpload(input)).json()).toMatchObject({
      session: { id: sessionId, components: [{ bytesReceived: input.content.length }] },
    });

    const committed = await (await finalizeUpload(sessionId, replace)).json();
    expect(committed).toMatchObject({ outcome: 'committed' });
    expect(await (await finalizeUpload(sessionId, replace)).json()).toEqual(committed);
    expect(await readFile(path, 'utf8')).toBe(input.content);
    expect(await prisma.media.count({ where: { hash: hash(input.content) } })).toBe(1);
    expect(await prisma.deviceMediaReceipt.count({ where: { userId, assetId: input.id } })).toBe(1);
  });

  it('applies filename collision choices to the whole logical asset and rejects stale Replace versions', async () => {
    const capturedAt = '2024-04-05T12:00:00.000Z';
    await commitUpload(
      {
        id: 'collision-original',
        filename: 'collision.jpg',
        content: 'collision old',
        companion: { filename: 'collision.mov', content: 'old motion', role: 'paired-video' },
        capturedAt,
      },
      6
    );

    const { collision, sessionId } = await expectCollision(
      {
        id: 'collision-new',
        filename: 'collision.jpg',
        content: 'collision new',
        companion: { filename: 'collision.mov', content: 'new motion', role: 'paired-video' },
        capturedAt,
      },
      7
    );
    expect(collision.suggestedName).toBe('collision (1).jpg');

    const current = await prisma.media.findUniqueOrThrow({
      where: { id: collision.mediaId },
    });
    await prisma.media.update({
      where: { id: current.id },
      data: { metadata: { changed: true } },
    });
    const stale = await finalizeUpload(sessionId, {
      conflict: 'replace',
      collisionVersion: collision.version,
    });
    expect(await stale.json()).toMatchObject({ outcome: 'collision' });

    const refreshed: DeviceMediaUploadFinalizeResponse = await (await finalizeUpload(sessionId)).json();
    expect(refreshed.outcome).toBe('collision');
    assert.isDefined(refreshed.collision);
    const replaced = await finalizeUpload(sessionId, {
      conflict: 'replace',
      collisionVersion: refreshed.collision.version,
    });
    expect(await replaced.json()).toMatchObject({ outcome: 'committed' });
    const replacement = await prisma.media.findFirstOrThrow({
      where: {
        shelfId: personalShelfId,
        files: { some: { hash: hash('collision new') } },
      },
      include: { files: true },
    });
    expect(replacement.files.map((file) => file.hash).sort()).toEqual(
      [hash('collision new'), hash('new motion')].sort()
    );
  });

  it.each(['rename', 'skip'] as const)(
    'rechecks bytes and current matches only for a publishing collision choice (%s)',
    async (conflict) => {
      const filename = `retry-${conflict}.jpg`;
      const capturedAt = '2024-06-07T12:00:00.000Z';
      const original = `original ${conflict}`;
      const changed = `changed ${conflict}`;
      await commitUpload({
        id: `retry-original-${conflict}`,
        filename,
        capturedAt,
        content: original,
      });

      using check = vi.spyOn(deviceMedia, 'check');
      using readStream = vi.spyOn(fs, 'createReadStream');
      syncBuiltinESMExports();
      onTestFinished(syncBuiltinESMExports);
      const staged = await expectCollision({ id: `retry-new-${conflict}`, filename, capturedAt, content: changed });
      const stagingReads = () =>
        readStream.mock.calls.filter(([file]) => String(file).startsWith(stagingRoot(staged.sessionId)));
      expect(stagingReads()).toHaveLength(1);
      check.mockClear();
      readStream.mockClear();
      const retried = await finalizeUpload(staged.sessionId, { conflict });
      expect(await retried.json()).toMatchObject({ outcome: conflict === 'rename' ? 'committed' : 'skipped' });
      expect(stagingReads()).toHaveLength(conflict === 'rename' ? 1 : 0);
      expect(check).toHaveBeenCalledTimes(conflict === 'rename' ? 1 : 0);
    }
  );

  it('rejects a same-size staging edit while awaiting a rename decision', async () => {
    const input = { filename: 'rename-integrity.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
    await commitUpload({ ...input, id: 'rename-first', content: 'initial rename-integrity version' });
    const { sessionId } = await expectCollision({ ...input, id: 'rename-second', content: 'original' });
    const root = stagingRoot(sessionId);
    await writeFile(join(root, (await readdir(root))[0]), 'modified');
    await expectStatus(409, finalizeUpload(sessionId, { conflict: 'rename' }));
    expect(await prisma.deviceMediaReceipt.count({ where: { assetId: 'rename-second' } })).toBe(0);
  });

  it('restarts expired partial uploads and preserves completed replies past the staging deadline', async () => {
    const input = { id: 'expired-resume', filename: 'expired-resume.jpg', content: 'expired resume bytes' };
    const session = await openUpload(input);
    await expectStatus(201, sendUploadChunk(session.id, session.components[0].id, 0, 'expired'));
    const expire = () =>
      prisma.deviceMediaUploadSession.update({
        where: { id: session.id },
        data: { expiresAt: new Date(0) },
      });
    await expire();
    await expectStatus(409, finalizeUpload(session.id));
    expect(await openUpload(input)).toMatchObject({
      id: session.id,
      status: 'open',
      components: [{ bytesReceived: 0 }],
    });
    const { result } = await commitUpload(input);
    await expire();
    await deviceMediaUpload.cleanupExpiredUploads();
    expect(await expectJson(201, startUpload(input))).toEqual(result);
  });

  it('reserves trashed and numbered stems even when their files are missing on disk', async () => {
    const capturedAt = '2024-06-07T12:00:00.000Z';
    for (const stem of ['reserved', 'reserved (1)']) {
      const { mediaId } = await commitUpload({ id: stem, filename: stem + '.jpg', content: stem, capturedAt });
      await changePhoto(mediaId, 'trash');
      const row = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
      await rm(join(tempDir, 'storage', row.path));
    }
    const { mediaId } = await commitUpload({
      id: 'next-reserved',
      filename: 'reserved.jpg',
      content: 'new reserved',
      capturedAt,
    });
    expect((await prisma.media.findUniqueOrThrow({ where: { id: mediaId } })).path).toMatch(/reserved \(2\)\.jpg$/);
  });

  it('cleans up expired sessions and orphaned staging while preserving active uploads', async () => {
    await expect(stat(stagingRoot('startup-orphan'))).rejects.toMatchObject({ code: 'ENOENT' });
    const open = async (id: string) => {
      const session = await openUpload({ id, filename: `${id}.jpg`, content: `${id} bytes` });
      expect((await sendUploadChunk(session.id, session.components[0].id, 0, id)).status).toBe(201);
      return session.id;
    };
    const expired = await open('cleanup-expired');
    const active = await open('cleanup-active');
    const orphan = stagingRoot('cleanup-orphan');
    await mkdir(orphan, { recursive: true });
    await prisma.deviceMediaUploadSession.update({ where: { id: expired }, data: { expiresAt: new Date(0) } });

    await deviceMediaUpload.cleanupExpiredUploads();

    expect(await prisma.deviceMediaUploadSession.findUnique({ where: { id: expired } })).toBeNull();
    await expect(stat(stagingRoot(expired))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await prisma.deviceMediaUploadSession.findUnique({ where: { id: active } })).toMatchObject({
      status: 'open',
    });
    expect((await stat(stagingRoot(active))).isDirectory()).toBe(true);
    const restarted = await startUpload({
      id: 'cleanup-expired',
      filename: 'cleanup-expired.jpg',
      content: 'cleanup-expired bytes',
    });
    expect(await restarted.json()).toMatchObject({
      outcome: 'upload',
      session: { components: [{ bytesReceived: 0 }] },
    });
  });

  it('requires explicit rebackup after purge and rejects invalid upload identities', async () => {
    const original = 'purged upload bytes';
    const { mediaId } = await commitUpload({
      id: 'purge-upload-original',
      filename: 'purged-upload.jpg',
      content: original,
      capturedAt: '2024-05-06T12:00:00.000Z',
    });
    await changePhoto(mediaId, 'trash');
    await changePhoto(mediaId, 'purge');

    const retry = {
      id: 'purge-upload-retry',
      filename: 'purged-upload.jpg',
      content: original,
      sourceId: 'camera-reinstall',
      assetId: 'purged-upload',
      capturedAt: '2024-05-06T12:00:00.000Z',
    };
    const blocked = await startUpload(retry);
    expect(await blocked.json()).toMatchObject({
      outcome: 'blocked',
      errorKey: 'api.deviceMediaBackupAgainRequired',
    });

    await expectStatus(400, startUpload({ ...retry, allowDeletionOverride: 'false' as unknown as boolean }));
    await commitUpload({ ...retry, allowDeletionOverride: true });

    const invalidPath = await startUpload({
      id: 'invalid-path',
      filename: '../escape.jpg',
      content: 'safe bytes',
    });
    expect(invalidPath.status).toBe(400);

    const oversized = await galleryRequest('/device-media/upload', 'POST', {
      clientUploadId: 'oversized',
      installationId: 'oversized-installation',
      sourceId: 'camera',
      assetId: 'oversized',
      components: [
        {
          role: 'main',
          filename: 'oversized.jpg',
          sha256: hash('oversized'),
          size: 10_737_418_241,
        },
      ],
    });
    expect(oversized.status).toBe(400);

    const otherOwner = await prisma.user.create({
      data: { email: 'upload-album-owner@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const otherShelf = await prisma.shelf.create({
      data: { name: 'Other upload album', ownerId: otherOwner.id },
      select: { id: true },
    });
    const inaccessibleAlbum = await prisma.album.create({
      data: { name: 'Inaccessible', ownerId: otherOwner.id, shelfId: otherShelf.id },
      select: { id: true },
    });
    expect(
      (
        await startUpload({
          id: 'inaccessible-album',
          filename: 'inaccessible-album.jpg',
          content: 'album permission',
          albumId: inaccessibleAlbum.id,
        })
      ).status
    ).toBe(404);
  });

  it('keeps bytes committed and reports target-album deletion independently', async () => {
    const album = await createAlbum('Deleted while queued');
    const content = 'album deleted during transfer';
    const session = await openUpload({
      id: 'album-deleted',
      filename: 'album-deleted.jpg',
      content,
      albumId: album.id,
      capturedAt: '2024-06-07T12:00:00.000Z',
    });
    await prisma.album.update({ where: { id: album.id }, data: { deletedAt: new Date() } });
    await sendUploadChunk(session.id, session.components[0].id, 0, content);
    const finalized = await finalizeUpload(session.id);
    expect(await finalized.json()).toMatchObject({
      outcome: 'committed',
      placement: 'not-in-target-album',
    });
  });

  it('requires Keep both for changed Gallery files while exact duplicates remain idempotent', async () => {
    const original = await uploadGalleryFile('gallery-collision.jpg', 'gallery original');
    expect(original.status).toBe(201);
    const originalBody = (await original.json()) as { id: string };

    const collision = await uploadGalleryFile('gallery-collision.jpg', 'gallery changed');
    expect(collision.status).toBe(409);

    const renamed = await uploadGalleryFile('gallery-collision.jpg', 'gallery changed', 'rename');
    expect(renamed.status).toBe(201);
    const renamedBody = (await renamed.json()) as { id: string };
    expect(renamedBody.id).not.toBe(originalBody.id);

    const duplicate = await uploadGalleryFile('gallery-collision.jpg', 'gallery original');
    expect(duplicate.status).toBe(201);
    expect(await duplicate.json()).toMatchObject({ id: originalBody.id });
  });
});

describe('deferred device derivatives', () => {
  const capturedAt = '2024-08-12T12:00:00.000Z';
  const image = async (color: string, width = 2100) =>
    new Uint8Array(
      await sharp({ create: { width, height: 480, channels: 3, background: color } })
        .jpeg()
        .toBuffer()
    );
  const getMedia = (id: string) => prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true } });
  const read = (path: string) => galleryRequest(path, 'GET');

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
      // Retries from earlier uploads share the same two worker slots. Count them, but only stall this test's jobs.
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
    expect(await (await finalizeUpload(sessionId)).json()).toEqual(result);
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
      expect(hash(new Uint8Array(await readFile(join(tempDir, 'storage', file.path))))).toBe(file.hash);
    }
    const check = await requestCheck(
      [
        {
          assetId: input.id,
          sourceId: 'camera',
          components: manifestFor(content, companion.content),
        },
      ],
      'installation-delayed'
    );
    expect(await check.json()).toMatchObject({ results: [{ status: 'on-server', verifiedComponents: 2, mediaId }] });
    const gallery = async (id: string, parent = '') => {
      const response = await read(
        `?itemIds=${id}&viewMode=photos-and-albums${parent ? '&parentAlbumId=' + parent : ''}`
      );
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

  it('rechecks the personal destination before committing a delayed rename', async () => {
    const filename = 'delayed-access.jpg';
    const input = { id: 'existing-access', filename, content: 'first version', capturedAt };
    await commitUpload(input);
    const changed = { ...input, id: 'lost-access', content: 'second version' };
    const { sessionId } = await expectCollision(changed);
    const where = { id: personalShelfId };
    await prisma.shelf.update({ where, data: { personal: false } });
    try {
      expect((await finalizeUpload(sessionId, { conflict: 'rename' })).status).toBe(403);
      expect(await prisma.media.count({ where: { hash: hash(changed.content) } })).toBe(0);
    } finally {
      await prisma.shelf.update({ where, data: { personal: true } });
    }
  });

  it('recovers interrupted small stills on bootstrap and copies the original preview', async () => {
    using _wake = vi.spyOn(derivatives, 'wake').mockImplementation(() => {});
    const content = await image('green', 640);
    const { mediaId } = await commitUpload({ id: 'restart', filename: 'restart.jpg', capturedAt, content });
    const row = await getMedia(mediaId);
    const { getThumbnailOutputPath, getStoredThumbnailPathForMedia, previewForThumbnail } =
      await importBuilt('common/media-assets');
    const preview = join(tempDir, 'appdata', previewForThumbnail(getStoredThumbnailPathForMedia(row)));
    await mkdir(dirname(preview), { recursive: true });
    await writeFile(`${preview}.pending.jpg`, 'partial');
    const { DeviceMediaDerivativesService } = await importBuilt('services/device-media-derivatives.service');
    const { MediaDerivativesService } = await importBuilt('services/media-derivatives.service');
    const { SettingsService } = await importBuilt('services/settings.service');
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

  it('limits concurrent generation and drains a burst despite repeated wakeups', async () => {
    const blocked = stall('-burst.jpg');
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = i + '-burst';
      const content = await image('navy', 600 + i * 10);
      const { mediaId } = await commitUpload({ id, filename: id + '.jpg', content, capturedAt });
      ids.push(mediaId);
      derivatives.wake();
    }
    await blocked.started;
    const where = { id: { in: ids }, derivativeDueAt: { not: null } };
    expect(await prisma.media.count({ where })).toBe(6);
    blocked.release();
    await vi.waitFor(async () => expect(await prisma.media.count({ where })).toBe(0), { timeout: 5000 });
    expect(blocked.peak()).toBe(2);
    expect(blocked.spy.mock.calls.filter(([job]) => ids.includes(job.id))).toHaveLength(6);
  });

  it('rolls back publication on a disk error and retries without another finalize', async () => {
    const filename = 'blocked-output.jpg';
    const blocked = stall(filename);
    const content = await image('pink');
    const { mediaId } = await commitUpload({ id: 'blocked-output', filename, content, capturedAt });
    await blocked.started;
    const row = await getMedia(mediaId);
    const { getThumbnailOutputPath } = await importBuilt('common/media-assets');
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
      const id = 'pending-' + action;
      const filename = id + '.jpg';
      const blocked = stall(filename);
      const content = await image({ restore: 'blue', permanent: 'purple', replace: 'yellow', scan: 'orange' }[action]);
      const { mediaId } = await commitUpload({ id, filename, content, capturedAt });
      await blocked.started;
      const row = await getMedia(mediaId);
      const { getThumbnailOutputPath } = await importBuilt('common/media-assets');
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
        expect(await committed.json()).toMatchObject({ outcome: 'committed' });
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
          hash: hash(changed),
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
});
