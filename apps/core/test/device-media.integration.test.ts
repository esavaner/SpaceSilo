import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { coreFixture, importBuilt } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let deviceMedia: import('../src/services/device-media.service').DeviceMediaService | undefined;
let deviceMediaUpload: import('../src/services/device-media-upload.service').DeviceMediaUploadService;
let tempDir: string | undefined;
let baseUrl: string;
let token: string;
let userId: string;
let personalGroupId: string;
let assetCounter = 0;

const jsonHeaders = { 'Content-Type': 'application/json' };
const hash = (content: string) => createHash('sha256').update(content).digest('hex');

function manifestFor(main: string, pairedVideo?: string) {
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
  content: string;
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

async function sendUploadChunk(sessionId: string, componentId: string, offset: number, content: string) {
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

async function stageUpload(started: Response, contents: string[], chunkSize = Number.POSITIVE_INFINITY) {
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

async function finishUpload(started: Response, contents: string[], chunkSize?: number) {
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

describe('device media backup checks', () => {
  it('bounds batches and only matches complete manifests in the personal group without a receipt', async () => {
    const main = 'shared main bytes';
    const companion = 'shared companion bytes';
    await createMedia({ main, pairedVideo: companion });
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
    await createMedia({ groupId: shared.id, ownerId: other.id, main: 'shared-only', pairedVideo: 'shared-only-pair' });

    const exact = await requestCheck([
      { sourceId: 'camera', assetId: 'exact', components: manifestFor(main, companion) },
    ]);
    expect(exact.status).toBe(201);
    expect(await exact.json()).toMatchObject({
      personalGroupId,
      results: [{ status: 'on-server', verifiedComponents: 2, requiredComponents: 2 }],
    });

    const partial = await requestCheck([
      { sourceId: 'camera', assetId: 'partial', components: manifestFor(main, 'different companion') },
    ]);
    expect(await partial.json()).toMatchObject({
      results: [{ status: 'partially-backed-up', verifiedComponents: 1, requiredComponents: 2 }],
    });

    const unrelated = await requestCheck([
      {
        sourceId: 'camera',
        assetId: 'shared-only',
        components: manifestFor('shared-only', 'shared-only-pair'),
      },
    ]);
    expect(await unrelated.json()).toMatchObject({ results: [{ status: 'local-only', verifiedComponents: 0 }] });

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
    const ambiguous = await requestCheck([
      { sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) },
    ]);
    expect(await ambiguous.json()).toMatchObject({ results: [{ status: 'unknown' }] });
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
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'first-installation',
      sourceId: 'camera',
      assetId: 'first-location',
      manifest: manifestFor(main),
      mediaId: media.id,
    });
    const checked = await requestCheck(
      [{ sourceId: 'downloads', assetId: 'second-location', components: manifestFor(main) }],
      'second-installation'
    );
    expect(await checked.json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: media.id }],
    });
    expect(await readFile(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`), 'utf8')).toBe(main);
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
