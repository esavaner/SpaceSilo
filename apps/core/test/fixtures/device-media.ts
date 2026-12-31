import type {
  DeviceMediaAssetCheckRequest,
  DeviceMediaHashCheckResponse,
  DeviceMediaUploadStartResponse,
  DeviceMediaUploadFinalizeResponse,
} from '@repo/shared/server';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assert, beforeAll, expect } from 'vitest';
import { changePhotos, startCore, expectJson, expectStatus, httpRequest, setupDevice, sha256 } from './core';
import { GalleryPurgeService } from '#build/services/gallery-purge.service';
import { DeviceMediaDerivativesService } from '#build/services/device-media-derivatives.service';
import { DeviceMediaService } from '#build/services/device-media.service';
import { DeviceMediaUploadService } from '#build/services/device-media-upload.service';

type Content = string | Uint8Array<ArrayBuffer>;

export function manifestFor(main: Content, pairedVideo?: string) {
  return [
    { role: 'main', sha256: sha256(main) },
    ...(pairedVideo === undefined ? [] : [{ role: 'paired-video', sha256: sha256(pairedVideo) }]),
  ];
}

export type UploadInput = {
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

export function uploadParts(input: UploadInput) {
  const main = { role: 'main', filename: input.filename, content: input.content };
  return input.companion ? [main, input.companion] : [main];
}

export let device: Awaited<ReturnType<typeof startDeviceMedia>>;

export function useDeviceMedia(prepare?: (dir: string) => Promise<void>) {
  beforeAll(async () => {
    device = await startDeviceMedia(prepare);
  }, 180_000);
}

async function startDeviceMedia(prepare?: (dir: string) => Promise<void>) {
  const fixture = await startCore(prepare);
  const { app, prisma, tempDir, apiUrl } = fixture;
  const { userId, personalShelfId, token } = await setupDevice(fixture);
  const deviceMedia = app.get(DeviceMediaService);
  const deviceMediaUpload = app.get(DeviceMediaUploadService);
  let assetCounter = 0;

  const createAlbum = (name: string, parentId?: string) =>
    prisma.album.create({ data: { name, ownerId: userId, shelfId: personalShelfId, parentId }, select: { id: true } });

  function createOtherShelf(name: string, access?: 'read' | 'edit') {
    return prisma.shelf.create({
      data: {
        name,
        owner: { create: { email: name + '@example.test', password: 'unused' } },
        members: access ? { create: { userId, access } } : undefined,
      },
    });
  }

  function galleryRequest(path: string, method: string, body?: object) {
    return httpRequest(apiUrl + '/gallery' + path, { token, method, body });
  }

  async function changePhoto(id: string, action: 'trash' | 'restore' | 'purge', status = 200) {
    const { shelfId } = await prisma.media.findUniqueOrThrow({ where: { id }, select: { shelfId: true } });
    await expectStatus(status, changePhotos(apiUrl, token, action, shelfId, [id]));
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
        hash: sha256(primary.content),
        stemKey: stem,
        ownerId,
        shelfId,
        files: {
          create: files.map((file) => ({
            originalName: file.name,
            path: `${shelfId}/${file.name}`,
            hash: sha256(file.content),
            size: Buffer.byteLength(file.content),
            role: file.role,
            displayable: true,
          })),
        },
      },
      include: { files: true },
    });
  }

  async function backedUpPhoto(main: string, installationId: string, assetId = main, pairedVideo?: string) {
    const media = await createMedia({ main, pairedVideo });
    const asset = { sourceId: 'camera', assetId, components: manifestFor(main, pairedVideo) };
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

  function requestCheck(assets: DeviceMediaAssetCheckRequest[], installationId = 'device-installation') {
    return galleryRequest('/device-media/check', 'POST', { installationId, assets });
  }

  async function checkAssets(assets: DeviceMediaAssetCheckRequest[], installationId?: string) {
    const body: DeviceMediaHashCheckResponse = await expectJson(201, requestCheck(assets, installationId));
    expect(body.personalShelfId).toBe(personalShelfId);
    return body.results;
  }

  function stagingRoot(sessionId: string) {
    return join(tempDir, 'appdata', 'device-media-uploads', sessionId);
  }

  function requestStart(input: UploadInput) {
    const components = uploadParts(input).map(({ role, filename, content }) => ({
      role,
      filename,
      sha256: sha256(content),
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

  function requestFinalize(sessionId: string, body: object = {}) {
    return galleryRequest(`/device-media/upload/${sessionId}/finalize`, 'POST', body);
  }

  const startUpload = (input: UploadInput): Promise<DeviceMediaUploadStartResponse> =>
    expectJson(201, requestStart(input));
  const finalizeUpload = (id: string, body?: object): Promise<DeviceMediaUploadFinalizeResponse> =>
    expectJson(201, requestFinalize(id, body));

  async function openUpload(input: UploadInput) {
    const { outcome, session } = await startUpload(input);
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
        const chunk = sendUploadChunk(session.id, component.id, offset, contents[index].slice(offset, end));
        offset = (await expectJson(201, chunk)).bytesReceived;
        expect(offset).toBe(end);
      }
    }
    return session.id;
  }

  async function finishUpload(input: UploadInput, chunkSize?: number) {
    const sessionId = await stageUpload(input, chunkSize);
    const result = await finalizeUpload(sessionId);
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

  return {
    ...fixture,
    token,
    userId,
    personalShelfId,
    deviceMedia,
    deviceMediaUpload,
    derivatives: app.get(DeviceMediaDerivativesService),
    purges: app.get(GalleryPurgeService),
    galleryRequest,
    createAlbum,
    createOtherShelf,
    changePhoto,
    createMedia,
    backedUpPhoto,
    requestCheck,
    checkAssets,
    stagingRoot,
    requestStart,
    startUpload,
    openUpload,
    sendUploadChunk,
    stageUpload,
    requestFinalize,
    finalizeUpload,
    commitUpload,
    expectCollision,
  };
}
