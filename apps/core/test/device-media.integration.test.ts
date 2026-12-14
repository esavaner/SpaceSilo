import { JwtService } from '@nestjs/jwt';
import type { DeviceMediaAssetCheckRequest, DeviceMediaHashCheckResult } from '@repo/shared/server';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { appendFile, mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { coreFixture, importBuilt } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let deviceMedia: import('../src/services/device-media.service').DeviceMediaService | undefined;
let deviceMediaUpload: import('../src/services/device-media-upload.service').DeviceMediaUploadService;
let mediaService: import('../src/services/media.service').MediaService;
let derivatives: import('../src/services/device-media-derivatives.service').DeviceMediaDerivativesService;
let tempDir: string | undefined;
let baseUrl: string;
let token: string;
let userId: string;
let personalGroupId: string;
let assetCounter = 0;

const jsonHeaders = { 'Content-Type': 'application/json' };
type Content = string | Uint8Array<ArrayBuffer>;
const hash = (content: Content) => createHash('sha256').update(content).digest('hex');

function manifestFor(main: Content, pairedVideo?: string) {
  return [
    { role: 'main', sha256: hash(main) },
    ...(pairedVideo === undefined ? [] : [{ role: 'paired-video', sha256: hash(pairedVideo) }]),
  ];
}

function stagingRoot(sessionId: string) {
  return join(tempDir!, 'appdata', 'device-media-uploads', sessionId);
}

async function requestCheck(assets: unknown[], installationId = 'device-installation') {
  return fetch(`${baseUrl}/api/gallery/device-media/check`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ installationId, assets }),
  });
}

async function startUpload(input: {
  id: string;
  filename: string;
  content: Content;
  role?: string;
  sourceId?: string;
  assetId?: string;
  albumId?: string;
  capturedAt?: string;
  allowDeletionOverride?: boolean;
  companion?: { filename: string; content: string; role: string };
}) {
  const components = [
    {
      role: input.role ?? 'main',
      filename: input.filename,
      sha256: hash(input.content),
      size: Buffer.byteLength(input.content),
    },
    ...(input.companion
      ? [
          {
            role: input.companion.role,
            filename: input.companion.filename,
            sha256: hash(input.companion.content),
            size: Buffer.byteLength(input.companion.content),
          },
        ]
      : []),
  ];
  return fetch(`${baseUrl}/api/gallery/device-media/upload`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      clientUploadId: input.id,
      installationId: `installation-${input.id}`,
      sourceId: input.sourceId ?? 'camera',
      assetId: input.assetId ?? input.id,
      components,
      capturedAt: input.capturedAt,
      albumId: input.albumId,
      allowDeletionOverride: input.allowDeletionOverride,
    }),
  });
}

async function sendUploadChunk(sessionId: string, componentId: string, offset: number, content: Content) {
  const body = new FormData();
  body.append('offset', String(offset));
  body.append('chunk', new Blob([content]), 'chunk.bin');
  return fetch(`${baseUrl}/api/gallery/device-media/upload/${sessionId}/chunks/${componentId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body,
  });
}

async function finalizeUpload(sessionId: string, body: unknown = {}) {
  return fetch(`${baseUrl}/api/gallery/device-media/upload/${sessionId}/finalize`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function uploadGalleryFile(name: string, content: string, conflict?: 'rename') {
  const body = new FormData();
  body.append('groupId', personalGroupId);
  body.append('capturedAt', '2024-07-08T12:00:00.000Z');
  if (conflict) body.append('conflict', conflict);
  body.append('file', new Blob([content]), name);
  return fetch(`${baseUrl}/api/gallery/photo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body,
  });
}

async function stageUpload(started: Response, contents: Content[], chunkSize = Number.POSITIVE_INFINITY) {
  const body = (await started.json()) as {
    outcome: string;
    session?: {
      id: string;
      components: Array<{ id: string; size: number; bytesReceived: number }>;
    };
  };
  expect(body.outcome).toBe('upload');
  for (const [index, component] of body.session!.components.entries()) {
    let offset = component.bytesReceived;
    while (offset < contents[index].length) {
      const end = Math.min(contents[index].length, offset + chunkSize);
      const response = await sendUploadChunk(
        body.session!.id,
        component.id,
        offset,
        contents[index].slice(offset, end)
      );
      expect(response.status).toBe(201);
      offset = (await response.json()).bytesReceived;
    }
  }
  return body.session!.id;
}

async function finishUpload(started: Response, contents: Content[], chunkSize?: number) {
  const sessionId = await stageUpload(started, contents, chunkSize);
  return { sessionId, finalized: await finalizeUpload(sessionId) };
}

async function createMedia({
  groupId = personalGroupId,
  ownerId = userId,
  main,
  pairedVideo,
  deletedAt,
}: {
  groupId?: string;
  ownerId?: string;
  main: string;
  pairedVideo?: string;
  deletedAt?: Date;
}) {
  if (!prisma || !tempDir) throw new Error('Test services were not initialized');
  assetCounter += 1;
  const stem = `device-${assetCounter}`;
  const files = [
    { name: `${stem}.jpg`, content: main, role: 'main', displayable: true },
    ...(pairedVideo === undefined
      ? []
      : [{ name: `${stem}.mov`, content: pairedVideo, role: 'paired-video', displayable: true }]),
  ];
  for (const file of files) {
    const filePath = join(tempDir, 'storage', groupId, file.name);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content);
  }
  const [primary] = files;
  return prisma.media.create({
    data: {
      url: '',
      path: `${groupId}/${primary.name}`,
      hash: hash(primary.content),
      stemKey: stem,
      ownerId,
      groupId,
      ...(deletedAt ? { deletedAt } : {}),
      files: {
        create: files.map((file) => ({
          originalName: file.name,
          path: `${groupId}/${file.name}`,
          hash: hash(file.content),
          size: Buffer.byteLength(file.content),
          role: file.role,
          displayable: file.displayable,
        })),
      },
    },
    include: { files: true },
  });
}

beforeAll(async () => {
  const fixture = await startCore({
    http: true,
    prepare: async (dir) => {
      await mkdir(join(dir, 'appdata', 'device-media-uploads', 'startup-orphan'), { recursive: true });
    },
  });
  const { app } = fixture;
  ({ prisma, tempDir } = fixture);
  const { DeviceMediaService } = await importBuilt<typeof import('../src/services/device-media.service')>(
    'services/device-media.service'
  );
  deviceMedia = app.get(DeviceMediaService);
  const { DeviceMediaUploadService } = await importBuilt<typeof import('../src/services/device-media-upload.service')>(
    'services/device-media-upload.service'
  );
  deviceMediaUpload = app.get(DeviceMediaUploadService);
  const { MediaService } = await importBuilt<typeof import('../src/services/media.service')>('services/media.service');
  mediaService = app.get(MediaService);
  const { DeviceMediaDerivativesService } = await importBuilt<
    typeof import('../src/services/device-media-derivatives.service')
  >('services/device-media-derivatives.service');
  derivatives = app.get(DeviceMediaDerivativesService);

  const user = await prisma.user.create({
    data: { email: 'device-user@example.test', password: 'irrelevant', role: 'user', name: 'Device User' },
    select: { id: true, email: true, role: true },
  });
  userId = user.id;
  const group = await prisma.group.create({
    data: { name: 'Personal', ownerId: userId, personal: true },
    select: { id: true },
  });
  personalGroupId = group.id;
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: 'not-used',
      expiresAt: new Date(Date.now() + 60_000),
    },
    select: { id: true },
  });
  token = app.get(JwtService).sign({
    sub: userId,
    email: user.email,
    role: user.role,
    sid: session.id,
    typ: 'access',
  });
  baseUrl = await app.getUrl();
}, 180_000);

async function expectIndependentChecks(
  assets: DeviceMediaAssetCheckRequest[],
  expected: Omit<DeviceMediaHashCheckResult, 'sourceId' | 'assetId' | 'requiredComponents'>[]
) {
  const results = assets.map(({ sourceId, assetId, components }, index) => ({
    sourceId,
    assetId,
    requiredComponents: components.length,
    ...expected[index],
  }));
  const check = async (batch: typeof assets) => {
    const response = await requestCheck(batch);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.personalGroupId).toBe(personalGroupId);
    return body.results;
  };
  for (const [index, asset] of assets.entries()) {
    expect(await check([asset])).toEqual([results[index]]);
  }
  expect(await check(assets)).toEqual(results);
  expect(await check([...assets].reverse())).toEqual([...results].reverse());
}

describe('device media backup checks', () => {
  it('refreshes only complete active bindings across repeated batch checks', async () => {
    const prepare = async (main: string) => {
      const media = await createMedia({ main });
      const asset = { sourceId: 'camera', assetId: main, components: manifestFor(main) };
      const receipt = await deviceMedia!.commitReceipt({
        userId,
        installationId: 'repeat',
        sourceId: asset.sourceId,
        assetId: asset.assetId,
        manifest: asset.components,
        mediaId: media.id,
      });
      return { asset, media, receipt };
    };
    const ready = [await prepare('ready one'), await prepare('ready two')];
    const missing = await prepare('unavailable binding');
    const trashed = await prepare('trashed binding');
    await rm(join(tempDir!, 'storage', missing.media.path));
    await deviceMedia!.markTrashed([trashed.media.id]);
    const items = [...ready, missing, trashed];
    const assets = items.map(({ asset }) => asset);
    const where = { id: { in: items.map(({ receipt }) => receipt.id) } };
    for (const batch of [assets, [...assets].reverse()]) {
      const before = await prisma!.deviceMediaReceipt.findMany({ where });
      const response = await requestCheck(batch);
      expect(response.status).toBe(201);
      const current = await prisma!.deviceMediaReceipt.findMany({ where });
      for (const receipt of before) {
        const row = current.find(({ id }) => id === receipt.id)!;
        if (ready.some((item) => item.receipt.id === receipt.id)) {
          expect(row).toMatchObject({ state: 'active', mediaId: receipt.mediaId, lifecycleAt: null });
          expect(row.lastVerifiedAt!.getTime()).toBeGreaterThan(receipt.lastVerifiedAt!.getTime());
        } else {
          expect(row).toEqual(receipt);
        }
      }
    }
  });

  it('keeps unavailable matches isolated from new photos in either order and across sources', async () => {
    const media = await createMedia({ main: 'unavailable original' });
    await prisma!.mediaFile.update({ where: { id: media.files[0].id }, data: { available: false } });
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
    const path = join(tempDir!, 'storage', companion.path);
    await writeFile(path, video.slice(1));
    await expectIndependentChecks([exact, partial], [incomplete, { status: 'unknown', verifiedComponents: 0 }]);
    await rm(path);
    await expectIndependentChecks([partial, exact], [{ status: 'unknown', verifiedComponents: 0 }, incomplete]);
  });

  it('bounds batches and only matches complete manifests in the personal group without a receipt', async () => {
    const main = 'shared main bytes';
    const companion = 'shared companion bytes';
    const personal = await createMedia({ main, pairedVideo: companion });
    const other = await prisma!.user.create({
      data: { email: 'other-shared@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const shared = await prisma!.group.create({
      data: {
        name: 'Readable shared group',
        ownerId: other.id,
        members: { create: { userId, access: 'read' } },
      },
      select: { id: true },
    });
    const sharedMedia = await createMedia({
      groupId: shared.id,
      ownerId: other.id,
      main: 'shared-only',
      pairedVideo: 'shared-only-pair',
    });
    const sharedManifest = manifestFor('shared-only', 'shared-only-pair');
    await deviceMedia!.commitReceipt({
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

  it('verifies moved media only through an accessible account receipt without exposing a group', async () => {
    const movedOwner = await prisma!.user.create({
      data: { email: 'moved-owner@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const movedGroup = await prisma!.group.create({
      data: { name: 'Inaccessible destination', ownerId: movedOwner.id },
      select: { id: true },
    });
    const moved = await createMedia({ groupId: movedGroup.id, ownerId: movedOwner.id, main: 'moved bytes' });
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'old-installation',
      sourceId: 'camera',
      assetId: 'moved',
      manifest: manifestFor('moved bytes'),
      mediaId: moved.id,
    });

    const inaccessible = await requestCheck([
      { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') },
    ]);
    const inaccessibleBody = await inaccessible.json();
    expect(inaccessibleBody).toMatchObject({ results: [{ status: 'unknown' }] });
    expect(JSON.stringify(inaccessibleBody)).not.toContain(movedGroup.id);
    expect(JSON.stringify(inaccessibleBody)).not.toContain(moved.path);

    await prisma!.groupMember.create({ data: { groupId: movedGroup.id, userId, access: 'read' } });
    const accessible = await requestCheck([
      { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') },
    ]);
    expect(await accessible.json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: moved.id }],
    });
  });

  it('preserves receipt lifecycle through Trash, purge, and recreated index rows', async () => {
    const main = 'trash and purge';
    const media = await createMedia({ main });
    const manifest = manifestFor(main);
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'device',
      sourceId: 'camera',
      assetId: 'lifecycle',
      manifest,
      mediaId: media.id,
    });
    const trash = await fetch(`${baseUrl}/api/gallery/photo/trash`, {
      method: 'PATCH',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [media.id] }),
    });
    expect(trash.status).toBe(200);
    expect(
      await requestCheck([{ sourceId: 'camera', assetId: 'lifecycle', components: manifest }]).then((r) => r.json())
    ).toMatchObject({ results: [{ status: 'in-server-trash', receiptId: receipt.id }] });

    const purge = await fetch(`${baseUrl}/api/gallery/photo/permanent`, {
      method: 'DELETE',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [media.id] }),
    });
    expect(purge.status).toBe(200);
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      state: 'purged',
      mediaId: media.id,
    });
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBeGreaterThan(0);
    await expect(stat(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`))).rejects.toThrow();

    const recreated = await prisma!.media.create({
      data: {
        url: '',
        path: media.path,
        hash: media.hash,
        stemKey: `${media.stemKey}-recreated`,
        ownerId: userId,
        groupId: personalGroupId,
        files: {
          create: {
            originalName: `${media.stemKey}.jpg`,
            path: media.path,
            hash: media.hash,
            size: Buffer.byteLength(main),
            role: 'main',
            displayable: true,
            available: false,
          },
        },
      },
      select: { id: true },
    });
    expect(recreated.id).not.toBe(media.id);
    expect(
      await requestCheck([{ sourceId: 'new-install', assetId: 'same', components: manifest }]).then((r) => r.json())
    ).toMatchObject({ results: [{ status: 'deleted-on-server' }] });

    await expect(
      deviceMedia!.commitReceipt({
        userId,
        installationId: 'new-install',
        sourceId: 'camera',
        assetId: 'retry',
        manifest,
        mediaId: recreated.id,
      })
    ).rejects.toThrow();
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBeGreaterThan(0);

    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'new-install',
      sourceId: 'camera',
      assetId: 'retry',
      manifest,
      mediaId: recreated.id,
      allowDeletionOverride: true,
    });
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBe(0);
    expect(await prisma!.deviceMediaReceipt.count({ where: { userId, state: 'active' } })).toBeGreaterThan(0);
  });

  it('keeps reset gaps Unknown and rebinds only a unique freshly verified manifest', async () => {
    const main = 'reset-safe bytes';
    const original = await createMedia({ main });
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'reset-device',
      sourceId: 'camera',
      assetId: 'reset-safe',
      manifest: manifestFor(main),
      mediaId: original.id,
    });
    await prisma!.media.delete({ where: { id: original.id } });

    const gap = await requestCheck([{ sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) }]);
    expect(await gap.json()).toMatchObject({ results: [{ status: 'unknown' }] });

    const recreated = await prisma!.media.create({
      data: {
        url: '',
        path: original.path,
        hash: original.hash,
        stemKey: `${original.stemKey}-recreated`,
        ownerId: userId,
        groupId: personalGroupId,
        files: {
          create: {
            originalName: `${original.stemKey}.jpg`,
            path: original.path,
            hash: original.hash,
            size: Buffer.byteLength(main),
            role: 'main',
            displayable: true,
          },
        },
      },
      select: { id: true },
    });
    const rebound = await requestCheck([{ sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) }]);
    expect(await rebound.json()).toMatchObject({ results: [{ status: 'on-server', mediaId: recreated.id }] });
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: recreated.id,
    });

    await prisma!.deviceMediaReceipt.update({
      where: { id: receipt.id },
      data: { mediaId: 'missing-index-id' },
    });
    await createMedia({ main });
    const ambiguous = { sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) };
    const fresh = { sourceId: 'camera', assetId: 'fresh', components: manifestFor('fresh after reset') };
    await expectIndependentChecks(
      [ambiguous, fresh],
      [
        { status: 'unknown', verifiedComponents: 0 },
        { status: 'local-only', verifiedComponents: 0 },
      ]
    );
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: 'missing-index-id',
    });
  });

  it('rehashes a recreated file before rebinding a trashed receipt after an index reset', async () => {
    const main = 'strict original';
    const original = await createMedia({ main });
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'strict-reset',
      sourceId: 'camera',
      assetId: 'strict',
      manifest: manifestFor(main),
      mediaId: original.id,
    });
    await deviceMedia!.markTrashed([original.id]);
    await prisma!.media.delete({ where: { id: original.id } });
    const recreated = await createMedia({ main });
    const path = join(tempDir!, 'storage', recreated.path);
    const binding = () => prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } });
    await writeFile(path, 'x'.repeat(main.length));
    await deviceMedia!.reconcileAfterIndexReset();
    expect(await binding()).toMatchObject({ state: 'trashed', mediaId: original.id });
    await writeFile(path, main);
    await deviceMedia!.reconcileAfterIndexReset();
    expect(await binding()).toMatchObject({ state: 'trashed', mediaId: recreated.id });
  });

  it('trusts stored hashes for same-size files, but reports truncated and missing files as unknown', async () => {
    const main = 'same length old';
    const replacement = 'same length new';
    expect(Buffer.byteLength(main)).toBe(Buffer.byteLength(replacement));
    const media = await createMedia({ main });
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'changed-device',
      sourceId: 'camera',
      assetId: 'changed',
      manifest: manifestFor(main),
      mediaId: media.id,
    });
    const storedPath = join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`);
    const check = () =>
      requestCheck([{ sourceId: 'camera', assetId: 'changed', components: manifestFor(main) }], 'changed-device');
    await writeFile(storedPath, replacement);
    expect(await (await check()).json()).toMatchObject({
      results: [{ status: 'on-server', verifiedComponents: 1 }],
    });
    const started = await startUpload({ id: 'existing-stat-match', filename: 'same-size.jpg', content: main });
    expect(await started.json()).toMatchObject({ outcome: 'committed', mediaId: media.id });

    await writeFile(storedPath, replacement.slice(1));
    expect(await (await check()).json()).toMatchObject({ results: [{ status: 'unknown', verifiedComponents: 0 }] });
    await rm(storedPath);
    expect(await (await check()).json()).toMatchObject({ results: [{ status: 'unknown', verifiedComponents: 0 }] });
  });

  it('reuses one verified physical manifest across duplicate source observations and installations', async () => {
    const main = 'one physical copy';
    const media = await createMedia({ main });
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'first-installation',
      sourceId: 'camera',
      assetId: 'first-location',
      manifest: manifestFor(main),
      mediaId: media.id,
    });
    const asset = { sourceId: 'downloads', assetId: 'second-location', components: manifestFor(main) };
    const expected = { status: 'on-server', mediaId: media.id, receiptId: receipt.id, verifiedComponents: 1 } as const;
    await expectIndependentChecks([asset, { ...asset, sourceId: 'camera' }], [expected, expected]);
    expect(await readFile(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`), 'utf8')).toBe(main);
  });

  it('returns the original creation key on retry only for the verified observation that created the copy', async () => {
    const content = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'lime' } })
      .jpeg()
      .toBuffer();
    const input = { id: 'lost-commit', filename: 'lost-commit.jpg', content };
    const creationKey = hash('first run');
    const session = await stageUpload(await startUpload(input), [input.content]);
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
    expect(await prisma!.media.count({ where: { files: { some: { hash: hash(input.content) } } } })).toBe(1);
    expect(await prisma!.deviceMediaReceipt.count({ where: { mediaId: committed.mediaId, state: 'active' } })).toBe(1);
  });

  it('does not credit a run for content that appeared between start and finalize', async () => {
    const input = { id: 'concurrent-match', filename: 'concurrent.jpg', content: 'concurrent existing bytes' };
    const session = await stageUpload(await startUpload(input), [input.content]);
    const media = await createMedia({ main: input.content });
    const result = await (await finalizeUpload(session, { creationKey: hash('second run') })).json();
    expect(result).toMatchObject({ outcome: 'committed', mediaId: media.id, creationKey: null });
    expect(await (await startUpload(input)).json()).toEqual(result);
    expect(await prisma!.media.count({ where: { files: { some: { hash: hash(input.content) } } } })).toBe(1);
    expect(await prisma!.deviceMediaReceipt.count({ where: { mediaId: media.id, state: 'active' } })).toBe(1);
  });

  it('resumes acknowledged chunks and deduplicates complete manifests with separate receipts and placement', async () => {
    const main = 'resumable original';
    const started = await startUpload({
      id: 'resumable-first',
      filename: 'resumable.jpg',
      content: main,
      sourceId: 'camera',
      assetId: 'resumable',
      capturedAt: '2024-02-03T12:00:00.000Z',
    });
    const startedBody = (await started.json()) as {
      outcome: string;
      session: { id: string; components: Array<{ id: string }> };
    };
    expect(startedBody.outcome).toBe('upload');
    const firstChunk = main.slice(0, 5);
    const componentId = startedBody.session.components[0].id;
    const first = () => sendUploadChunk(startedBody.session.id, componentId, 0, firstChunk);
    for (const response of await Promise.all([first(), first()])) {
      expect(await response.json()).toMatchObject({ bytesReceived: firstChunk.length });
    }
    await appendFile(join(stagingRoot(startedBody.session.id), `0-${componentId}`), 'unacked');
    const second = await sendUploadChunk(
      startedBody.session.id,
      startedBody.session.components[0].id,
      firstChunk.length,
      main.slice(firstChunk.length)
    );
    expect(second.status).toBe(201);
    const finalized = await finalizeUpload(startedBody.session.id);
    expect(await finalized.json()).toMatchObject({ outcome: 'committed' });

    const committed = await prisma!.media.findFirstOrThrow({
      where: { groupId: personalGroupId, files: { some: { hash: hash(main) } } },
      include: { files: true },
    });
    expect(committed.path).toContain(`${personalGroupId}/_media/2024/02/`);
    expect(await readFile(join(tempDir!, 'storage', ...committed.files[0].path.split('/')), 'utf8')).toBe(main);

    const album = await prisma!.album.create({
      data: { name: 'Uploads', ownerId: userId, groupId: personalGroupId },
      select: { id: true },
    });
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
      await prisma!.deviceMediaReceipt.count({
        where: { userId, manifestKey: { not: '' } },
      })
    ).toBeGreaterThan(1);
    expect(await prisma!.album.findUnique({ where: { id: album.id }, select: { media: true } })).toMatchObject({
      media: [{ id: committed.id }],
    });
    const lookup = (photoIds: string[]) =>
      fetch(`${baseUrl}/api/gallery/album/${album.id}/sync-membership`, {
        method: 'POST',
        headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ photoIds }),
      });
    expect(await (await lookup([])).json()).toEqual({ available: true, photoIds: [] });
    expect(await (await lookup([committed.id, 'not-in-album'])).json()).toEqual({
      available: true,
      photoIds: [committed.id],
    });
    expect((await lookup(Array(101).fill(committed.id))).status).toBe(400);
    await prisma!.album.update({ where: { id: album.id }, data: { deletedAt: new Date() } });
    expect(await (await lookup([committed.id])).json()).toEqual({ available: false, photoIds: [] });

    const paired = await finishUpload(
      await startUpload({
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
      }),
      [main, 'different companion']
    );
    const pairedResult = await paired.finalized.json();
    expect(pairedResult).toMatchObject({ outcome: 'committed' });
    expect(pairedResult.mediaId).not.toBe(committed.id);
  });

  it('commits three independent uploads concurrently to one account and album exactly once', async () => {
    const album = await prisma!.album.create({
      data: { name: 'Concurrent uploads', ownerId: userId, groupId: personalGroupId },
    });
    const contents = ['concurrent one', 'concurrent two', 'concurrent three'];
    const sessions = await Promise.all(
      contents.map(async (content, index) => {
        const id = `parallel-${index}`;
        const started = await startUpload({ id, filename: `${id}.jpg`, content, albumId: album.id });
        return stageUpload(started, [content], 5);
      })
    );
    const responses = await Promise.all(sessions.map((id) => finalizeUpload(id)));
    const results = await Promise.all(responses.map((response) => response.json()));
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201]);
    for (const [index, result] of results.entries()) {
      expect(result).toMatchObject({ outcome: 'committed', placement: 'placed' });
      expect(await (await finalizeUpload(sessions[index])).json()).toEqual(result);
      const media = await prisma!.media.findMany({
        where: { ownerId: userId, groupId: personalGroupId, hash: hash(contents[index]) },
        include: { albums: true, files: true },
      });
      expect(media).toMatchObject([{ id: result.mediaId, albums: [{ id: album.id }] }]);
      expect(
        await prisma!.deviceMediaReceipt.findMany({ where: { userId, assetId: `parallel-${index}` } })
      ).toMatchObject([{ id: result.receiptId, mediaId: result.mediaId, state: 'active' }]);
      const original = join(tempDir!, 'storage', ...media[0].files[0].path.split('/'));
      expect(await readFile(original, 'utf8')).toBe(contents[index]);
    }
  });

  it('preserves unrelated files when a companion copy fails during replacement', async () => {
    const asset = { filename: 'occupied.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
    const original = 'original image';
    const first = await finishUpload(await startUpload({ ...asset, id: 'occupied', content: original }), [original]);
    const { mediaId } = await first.finalized.json();
    const media = await prisma!.media.findUniqueOrThrow({ where: { id: mediaId } });
    const path = join(tempDir!, 'storage', media.path);
    const companion = { filename: 'occupied.mov', role: 'paired-video', content: 'new motion' };
    const occupied = join(dirname(path), companion.filename);
    await writeFile(occupied, 'unrelated video', { flag: 'wx' });
    const input = { ...asset, id: 'occupied-replace', content: 'new image', companion };
    const { sessionId, finalized } = await finishUpload(await startUpload(input), [input.content, companion.content]);
    const { collision } = await finalized.json();

    const result = await finalizeUpload(sessionId, { conflict: 'replace', collisionVersion: collision.version });
    expect(result.ok).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(original);
    expect(await readFile(occupied, 'utf8')).toBe('unrelated video');
  });

  it('bounds serialization retries, rolls back a replacement and resumes from acknowledged bytes', async () => {
    const filename = 'contended.jpg';
    const capturedAt = '2024-06-07T12:00:00.000Z';
    const original = 'original before contention';
    const first = await finishUpload(
      await startUpload({ id: 'before-contention', filename, capturedAt, content: original }),
      [original]
    );
    const { mediaId } = await first.finalized.json();
    const previous = await prisma!.media.findUniqueOrThrow({ where: { id: mediaId } });
    const path = join(tempDir!, 'storage', ...previous.path.split('/'));
    const input = { id: 'contended', filename, capturedAt, content: 'replacement after contention' };
    const { sessionId, finalized } = await finishUpload(await startUpload(input), [input.content]);
    const { collision } = await finalized.json();
    const replace = { conflict: 'replace', collisionVersion: collision.version };

    // Fail the last write after media and receipt changes. Sequence increments survive rollback.
    await prisma!.$executeRaw`CREATE SEQUENCE commit_attempts`;
    await prisma!.$executeRaw`
      CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('commit_attempts') <= 6 THEN
          RAISE serialization_failure;
        END IF;
        RETURN NEW;
      END $$`;
    await prisma!.$executeRaw`
      CREATE TRIGGER fail_commit BEFORE UPDATE ON "DeviceMediaUploadSession"
      FOR EACH ROW WHEN (NEW."clientUploadId" = 'contended' AND NEW.status = 'committed')
      EXECUTE FUNCTION fail_commit()`;
    onTestFinished(async () => {
      await prisma!.$executeRaw`DROP FUNCTION fail_commit() CASCADE`;
      await prisma!.$executeRaw`DROP SEQUENCE commit_attempts`;
    });

    const busy = await finalizeUpload(sessionId, replace);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toMatchObject({ message: 'api.deviceMediaUploadBusy' });
    expect(await prisma!.$queryRaw`SELECT last_value FROM commit_attempts`).toEqual([{ last_value: 5n }]);
    expect(await readFile(path, 'utf8')).toBe(original);
    expect(await prisma!.deviceMediaReceipt.findFirst({ where: { userId, mediaId } })).toMatchObject({
      state: 'active',
    });
    expect(await prisma!.media.count({ where: { hash: hash(input.content) } })).toBe(0);
    expect(await (await startUpload(input)).json()).toMatchObject({
      session: { id: sessionId, components: [{ bytesReceived: input.content.length }] },
    });

    const committed = await (await finalizeUpload(sessionId, replace)).json();
    expect(committed).toMatchObject({ outcome: 'committed' });
    expect(await (await finalizeUpload(sessionId, replace)).json()).toEqual(committed);
    expect(await readFile(path, 'utf8')).toBe(input.content);
    expect(await prisma!.media.count({ where: { hash: hash(input.content) } })).toBe(1);
    expect(await prisma!.deviceMediaReceipt.count({ where: { userId, assetId: input.id } })).toBe(1);
  });

  it('applies filename collision choices to the whole logical asset and rejects stale Replace versions', async () => {
    const capturedAt = '2024-04-05T12:00:00.000Z';
    const first = await finishUpload(
      await startUpload({
        id: 'collision-original',
        filename: 'collision.jpg',
        content: 'collision old',
        companion: { filename: 'collision.mov', content: 'old motion', role: 'paired-video' },
        capturedAt,
      }),
      ['collision old', 'old motion'],
      6
    );
    expect(await first.finalized.json()).toMatchObject({ outcome: 'committed' });

    const secondStarted = await startUpload({
      id: 'collision-new',
      filename: 'collision.jpg',
      content: 'collision new',
      companion: { filename: 'collision.mov', content: 'new motion', role: 'paired-video' },
      capturedAt,
    });
    const second = await finishUpload(secondStarted, ['collision new', 'new motion'], 7);
    const collision = (await second.finalized.json()) as {
      outcome: string;
      collision: { version: string; suggestedName: string; mediaId: string };
    };
    expect(collision.outcome).toBe('collision');
    expect(collision.collision.suggestedName).toBe('collision (1).jpg');

    const current = await prisma!.media.findUniqueOrThrow({
      where: { id: collision.collision.mediaId },
    });
    await prisma!.media.update({
      where: { id: current.id },
      data: { metadata: { changed: true } },
    });
    const stale = await finalizeUpload(second.sessionId, {
      conflict: 'replace',
      collisionVersion: collision.collision.version,
    });
    expect(await stale.json()).toMatchObject({ outcome: 'collision' });

    const refreshed = (await (await finalizeUpload(second.sessionId)).json()) as {
      outcome: string;
      collision: { version: string };
    };
    expect(refreshed.outcome).toBe('collision');
    const replaced = await finalizeUpload(second.sessionId, {
      conflict: 'replace',
      collisionVersion: refreshed.collision.version,
    });
    expect(await replaced.json()).toMatchObject({ outcome: 'committed' });
    const replacement = await prisma!.media.findFirstOrThrow({
      where: {
        groupId: personalGroupId,
        files: { some: { hash: hash('collision new') } },
      },
      include: { files: true },
    });
    expect(replacement.files.map((file) => file.hash).sort()).toEqual(
      [hash('collision new'), hash('new motion')].sort()
    );
  });

  it.each(['rename', 'skip'] as const)(
    'does not rehash or look up a verified manifest on %s collision retry',
    async (conflict) => {
      const filename = `retry-${conflict}.jpg`;
      const capturedAt = '2024-06-07T12:00:00.000Z';
      const original = `original ${conflict}`;
      const changed = `changed ${conflict}`;
      const { finalized } = await finishUpload(
        await startUpload({ id: `retry-original-${conflict}`, filename, capturedAt, content: original }),
        [original]
      );
      expect(await finalized.json()).toMatchObject({ outcome: 'committed' });

      const check = vi.spyOn(deviceMedia!, 'check');
      const readStream = vi.spyOn(fs, 'createReadStream');
      syncBuiltinESMExports();
      onTestFinished(() => {
        check.mockRestore();
        readStream.mockRestore();
        syncBuiltinESMExports();
      });
      const staged = await finishUpload(
        await startUpload({ id: `retry-new-${conflict}`, filename, capturedAt, content: changed }),
        [changed]
      );
      expect(await staged.finalized.json()).toMatchObject({ outcome: 'collision' });
      const stagingReads = () =>
        readStream.mock.calls.filter(([file]) => String(file).startsWith(stagingRoot(staged.sessionId)));
      expect(stagingReads()).toHaveLength(1);
      check.mockClear();
      readStream.mockClear();
      const retried = await finalizeUpload(staged.sessionId, { conflict });
      expect(await retried.json()).toMatchObject({ outcome: conflict === 'rename' ? 'committed' : 'skipped' });
      expect(stagingReads()).toHaveLength(0);
      expect(check).not.toHaveBeenCalled();
    }
  );

  it('cleans up expired sessions and orphaned staging while preserving active uploads', async () => {
    await expect(stat(stagingRoot('startup-orphan'))).rejects.toMatchObject({ code: 'ENOENT' });
    const open = async (id: string) => {
      const { session } = await (await startUpload({ id, filename: `${id}.jpg`, content: `${id} bytes` })).json();
      expect((await sendUploadChunk(session.id, session.components[0].id, 0, id)).status).toBe(201);
      return session.id as string;
    };
    const expired = await open('cleanup-expired');
    const active = await open('cleanup-active');
    const orphan = stagingRoot('cleanup-orphan');
    await mkdir(orphan, { recursive: true });
    await prisma!.deviceMediaUploadSession.update({ where: { id: expired }, data: { expiresAt: new Date(0) } });

    await deviceMediaUpload.cleanupExpiredUploads();

    expect(await prisma!.deviceMediaUploadSession.findUnique({ where: { id: expired } })).toBeNull();
    await expect(stat(stagingRoot(expired))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await prisma!.deviceMediaUploadSession.findUnique({ where: { id: active } })).toMatchObject({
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
    const first = await finishUpload(
      await startUpload({
        id: 'purge-upload-original',
        filename: 'purged-upload.jpg',
        content: original,
        capturedAt: '2024-05-06T12:00:00.000Z',
      }),
      [original]
    );
    const firstResult = await first.finalized.json();
    expect(firstResult).toMatchObject({ outcome: 'committed' });
    await fetch(`${baseUrl}/api/gallery/photo/trash`, {
      method: 'PATCH',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [firstResult.mediaId] }),
    });
    await fetch(`${baseUrl}/api/gallery/photo/permanent`, {
      method: 'DELETE',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [firstResult.mediaId] }),
    });

    const blocked = await startUpload({
      id: 'purge-upload-retry',
      filename: 'purged-upload.jpg',
      content: original,
      sourceId: 'camera-reinstall',
      assetId: 'purged-upload',
      capturedAt: '2024-05-06T12:00:00.000Z',
    });
    expect(await blocked.json()).toMatchObject({
      outcome: 'blocked',
      errorKey: 'api.deviceMediaBackupAgainRequired',
    });

    const override = await finishUpload(
      await startUpload({
        id: 'purge-upload-retry',
        filename: 'purged-upload.jpg',
        content: original,
        sourceId: 'camera-reinstall',
        assetId: 'purged-upload',
        capturedAt: '2024-05-06T12:00:00.000Z',
        allowDeletionOverride: true,
      }),
      [original]
    );
    expect(await override.finalized.json()).toMatchObject({ outcome: 'committed' });

    const invalidPath = await startUpload({
      id: 'invalid-path',
      filename: '../escape.jpg',
      content: 'safe bytes',
    });
    expect(invalidPath.status).toBe(400);

    const oversized = await fetch(`${baseUrl}/api/gallery/device-media/upload`, {
      method: 'POST',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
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
      }),
    });
    expect(oversized.status).toBe(400);

    const otherOwner = await prisma!.user.create({
      data: { email: 'upload-album-owner@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const otherGroup = await prisma!.group.create({
      data: { name: 'Other upload album', ownerId: otherOwner.id },
      select: { id: true },
    });
    const inaccessibleAlbum = await prisma!.album.create({
      data: { name: 'Inaccessible', ownerId: otherOwner.id, groupId: otherGroup.id },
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
    const album = await prisma!.album.create({
      data: { name: 'Deleted while queued', ownerId: userId, groupId: personalGroupId },
      select: { id: true },
    });
    const content = 'album deleted during transfer';
    const started = await startUpload({
      id: 'album-deleted',
      filename: 'album-deleted.jpg',
      content,
      albumId: album.id,
      capturedAt: '2024-06-07T12:00:00.000Z',
    });
    const startBody = (await started.json()) as {
      session: { id: string; components: Array<{ id: string }> };
    };
    await prisma!.album.update({ where: { id: album.id }, data: { deletedAt: new Date() } });
    await sendUploadChunk(startBody.session.id, startBody.session.components[0].id, 0, content);
    const finalized = await finalizeUpload(startBody.session.id);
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
  const getMedia = (id: string) => prisma!.media.findUniqueOrThrow({ where: { id }, include: { files: true } });
  const headers = () => ({ ...jsonHeaders, Authorization: `Bearer ${token}` });
  const read = (path: string) => fetch(`${baseUrl}/api/gallery${path}`, { headers: headers() });
  const change = async (id: string, action: 'trash' | 'restore' | 'permanent') => {
    const response = await fetch(`${baseUrl}/api/gallery/photo/${action}`, {
      headers: headers(),
      method: action === 'permanent' ? 'DELETE' : 'PATCH',
      body: JSON.stringify({ photoIds: [id] }),
    });
    expect(response.ok).toBe(true);
  };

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
      if (!job.path.endsWith(suffix)) return processJob(job);
      peak = Math.max(peak, ++active);
      started.resolve();
      await gate.promise;
      const published = await processJob(job);
      active--;
      finished.resolve();
      return published;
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
    const root = await prisma!.album.create({ data: { name: 'Root', ownerId: userId, groupId: personalGroupId } });
    const album = await prisma!.album.create({
      data: { name: 'Child', ownerId: userId, groupId: personalGroupId, parentId: root.id },
    });
    const input = { id: 'delayed', filename, content, companion, capturedAt, albumId: album.id };
    const { finalized, sessionId } = await finishUpload(await startUpload(input), [content, companion.content]);
    const result = await finalized.json();
    expect(result).toMatchObject({ outcome: 'committed', placement: 'placed' });
    await blocked.started;
    const { mediaId, receiptId } = result;
    expect(await (await finalizeUpload(sessionId)).json()).toEqual(result);
    expect(await prisma!.deviceMediaUploadSession.findUnique({ where: { id: sessionId } })).toMatchObject({
      status: 'committed',
      mediaId,
      receiptId,
      placement: 'placed',
      completedAt: expect.any(Date),
    });
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receiptId } })).toMatchObject({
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
      expect(hash(new Uint8Array(await readFile(join(tempDir!, 'storage', file.path))))).toBe(file.hash);
    }
    const check = await requestCheck(
      [
        {
          assetId: input.id,
          sourceId: 'camera',
          components: [
            { role: 'main', sha256: hash(content) },
            { role: companion.role, sha256: hash(companion.content) },
          ],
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
      ['thumbnail', { height: 300 }],
      ['preview', { width: 1920 }],
    ] as const) {
      const response = await read(`/photo/${mediaId}/${path}`);
      expect(await sharp(Buffer.from(await response.arrayBuffer())).metadata()).toMatchObject(dimensions);
    }
  });

  it('rechecks the personal destination before committing a delayed rename', async () => {
    const filename = 'delayed-access.jpg';
    const input = { id: 'existing-access', filename, content: 'first version', capturedAt };
    await finishUpload(await startUpload(input), [input.content]);
    const changed = { ...input, id: 'lost-access', content: 'second version' };
    const { finalized, sessionId } = await finishUpload(await startUpload(changed), [changed.content]);
    expect(await finalized.json()).toMatchObject({ outcome: 'collision' });
    const where = { id: personalGroupId };
    await prisma!.group.update({ where, data: { personal: false } });
    try {
      expect((await finalizeUpload(sessionId, { conflict: 'rename' })).status).toBe(403);
      expect(await prisma!.media.count({ where: { hash: hash(changed.content) } })).toBe(0);
    } finally {
      await prisma!.group.update({ where, data: { personal: true } });
    }
  });

  it('recovers interrupted small stills on bootstrap without waiting for a needless preview', async () => {
    const wake = vi.spyOn(derivatives, 'wake').mockImplementation(() => {});
    onTestFinished(() => wake.mockRestore());
    const content = await image('green', 640);
    const { finalized } = await finishUpload(
      await startUpload({ id: 'restart', filename: 'restart.jpg', capturedAt, content }),
      [content]
    );
    const { mediaId } = await finalized.json();
    const row = await getMedia(mediaId);
    const { getThumbnailOutputPath, getPreviewOutputPath } =
      await importBuilt<typeof import('../src/common/media-assets')>('common/media-assets');
    const preview = getPreviewOutputPath(row);
    await mkdir(dirname(preview), { recursive: true });
    await writeFile(`${preview}.${mediaId}.pending.jpg`, 'partial');
    const { DeviceMediaDerivativesService } = await importBuilt<
      typeof import('../src/services/device-media-derivatives.service')
    >('services/device-media-derivatives.service');
    const restarted = new DeviceMediaDerivativesService(prisma!);
    onTestFinished(() => restarted.onModuleDestroy());
    restarted.onApplicationBootstrap();
    await vi.waitFor(async () => expect((await getMedia(mediaId)).derivativeDueAt).toBeNull());
    expect(await sharp(getThumbnailOutputPath(row)).metadata()).toMatchObject({ height: 300 });
    expect(fs.existsSync(preview)).toBe(false);
    expect(new Uint8Array(await (await read(`/photo/${mediaId}/preview`)).arrayBuffer())).toEqual(content);
  });

  it('limits concurrent generation and drains a burst despite repeated wakeups', async () => {
    const blocked = stall('-burst.jpg');
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = i + '-burst';
      const content = await image('navy', 600 + i * 10);
      const { finalized } = await finishUpload(await startUpload({ id, filename: id + '.jpg', content, capturedAt }), [
        content,
      ]);
      ids.push((await finalized.json()).mediaId);
      derivatives.wake();
    }
    await blocked.started;
    const where = { id: { in: ids }, derivativeDueAt: { not: null } };
    expect(await prisma!.media.count({ where })).toBe(6);
    blocked.release();
    await vi.waitFor(async () => expect(await prisma!.media.count({ where })).toBe(0), { timeout: 5000 });
    expect(blocked.peak()).toBe(2);
    expect(blocked.spy.mock.calls.filter(([job]) => ids.includes(job.id))).toHaveLength(6);
  });

  it('rolls back publication on a disk error and retries without another finalize', async () => {
    const filename = 'blocked-output.jpg';
    const blocked = stall(filename);
    const content = await image('pink');
    const { finalized } = await finishUpload(
      await startUpload({ id: 'blocked-output', filename, content, capturedAt }),
      [content]
    );
    const { mediaId } = await finalized.json();
    await blocked.started;
    const row = await getMedia(mediaId);
    const { getThumbnailOutputPath } =
      await importBuilt<typeof import('../src/common/media-assets')>('common/media-assets');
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
    expect(await sharp(target).metadata()).toMatchObject({ height: 300 });
    expect(new Uint8Array(await readFile(join(tempDir!, 'storage', row.path)))).toEqual(content);
  });

  it('bounds codec failures without changing the receipt, original or timestamps', async () => {
    const input = { id: 'broken', filename: 'broken.heic', content: 'unreadable image', capturedAt };
    const { finalized } = await finishUpload(await startUpload(input), [input.content]);
    const { mediaId, receiptId } = await finalized.json();
    const original = await getMedia(mediaId);
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) {
        await prisma!.media.update({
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
    expect(await readFile(join(tempDir!, 'storage', original.path), 'utf8')).toBe(input.content);
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receiptId } })).toMatchObject({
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
      const { finalized } = await finishUpload(await startUpload({ id, filename, content, capturedAt }), [content]);
      const { mediaId } = await finalized.json();
      await blocked.started;
      const row = await getMedia(mediaId);
      const { getThumbnailOutputPath } =
        await importBuilt<typeof import('../src/common/media-assets')>('common/media-assets');
      if (action === 'replace') {
        const next = await image('cyan');
        const replacement = await finishUpload(
          await startUpload({ id: 'new-version', filename, content: next, capturedAt }),
          [next]
        );
        const { collision } = await replacement.finalized.json();
        const committed = await finalizeUpload(replacement.sessionId, {
          conflict: 'replace',
          collisionVersion: collision.version,
        });
        expect(await committed.json()).toMatchObject({ outcome: 'committed' });
      } else if (action === 'scan') {
        const filePath = join(tempDir!, 'storage', row.path);
        const changed = await image('brown');
        await writeFile(filePath, changed);
        await mediaService.indexScannedFile({
          existingFileId: row.files[0].id,
          groupId: row.groupId,
          ownerId: row.ownerId,
          filePath,
          originalName: filename,
          stemKey: row.stemKey,
          hash: hash(changed),
          size: changed.length,
          modifiedAt: (await stat(filePath)).mtime,
        });
      } else {
        await change(mediaId, 'trash');
        if (action === 'permanent') await change(mediaId, 'permanent');
      }
      blocked.release();
      await blocked.finished;
      expect(fs.existsSync(getThumbnailOutputPath(row))).toBe(false);
      if (action === 'restore') {
        expect((await getMedia(mediaId)).thumbnailPath).toBeNull();
        await change(mediaId, 'restore');
        await vi.waitFor(async () => expect((await getMedia(mediaId)).thumbnailPath).toBeTruthy());
      } else if (action === 'scan') {
        const current = await getMedia(mediaId);
        expect(current.hash).not.toBe(row.hash);
        expect(current.derivativeDueAt).toBeNull();
        expect(current.thumbnailPath).toBeTruthy();
        expect(fs.existsSync(getThumbnailOutputPath(current))).toBe(true);
      } else {
        expect(await prisma!.media.findUnique({ where: { id: mediaId } })).toBeNull();
      }
    }
  );
});
