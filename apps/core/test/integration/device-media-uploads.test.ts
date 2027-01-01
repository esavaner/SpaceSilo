import { DEVICE_MEDIA_DIRECT_UPLOAD_MAX, DEVICE_MEDIA_UPLOAD_CHUNK_MAX, type MediaFile } from '@repo/shared/common';
import type { DeviceMediaUploadStartResponse } from '@repo/shared/server';
import { appendFile, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import sharp from 'sharp';
import { assert, expect, it, vi } from 'vitest';
import { expectJson, expectStatus, sha256 } from '../fixtures/core';
import { device, useDeviceMedia, manifestFor } from '../fixtures/device-media';
import { phoneCompanions, phoneManifest } from '../../../shared/test/phone-companions';

useDeviceMedia(async (dir) => {
  await mkdir(join(dir, 'appdata', 'device-media-uploads', 'startup-orphan'), { recursive: true });
});

it('rejects stale phone uploads until the phone acknowledges the current recovery', async () => {
  const { prisma, userId, galleryRequest } = device;
  const review = (syncReviewId: string | null) => prisma.user.update({ where: { id: userId }, data: { syncReviewId } });
  const request = (syncReviewId?: string) =>
    galleryRequest('/device-media/upload', 'POST', {
      sourceId: 'camera',
      assetId: 'review',
      installationId: 'phone',
      clientUploadId: 'review',
      components: phoneManifest,
      syncReviewId,
    });
  await review('current');
  try {
    for (const id of [undefined, 'previous'])
      expect(await expectJson(409, request(id))).toMatchObject({ message: 'api.backup.syncReview' });
    expect(await prisma.deviceMediaUploadSession.count({ where: { clientUploadId: 'review' } })).toBe(0);
    await expectStatus(201, request('current'));
  } finally {
    await review(null);
  }
});

it('resumes a split phone set and verifies every stored byte, role and receipt on replay', async () => {
  const { prisma, tempDir, galleryRequest, checkAssets, sendUploadChunk, finalizeUpload } = device;
  const identity = { sourceId: 'camera-194', assetId: 'asset-194', installationId: 'phone-194' };
  const start = async (): Promise<DeviceMediaUploadStartResponse> => {
    const request = galleryRequest('/device-media/upload', 'POST', {
      ...identity,
      components: phoneManifest,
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
  expect(resumed.session.components.map((c) => c.bytesReceived)).toEqual([phoneManifest[0].size, 3, 0, 0]);
  for (const component of resumed.session.components) {
    if (component.bytesReceived < component.size) await send(component.position, component.bytesReceived);
  }
  const { mediaId, receiptId } = await finalizeUpload(session.id);
  assert.isDefined(mediaId);
  assert.isDefined(receiptId);
  const manifest = phoneManifest.map(({ role, sha256 }) => ({ role, sha256 }));
  for (let pass = 0; pass < 2; pass++) {
    if (pass) expect(await start()).toMatchObject({ outcome: 'committed', mediaId, receiptId });
    const results = await checkAssets(
      [{ sourceId: identity.sourceId, assetId: identity.assetId, components: manifest }],
      identity.installationId
    );
    expect(results).toMatchObject([
      {
        status: 'on-server',
        mediaId,
        receiptId,
        requiredComponents: 4,
        verifiedComponents: 4,
      },
    ]);
    const files: MediaFile[] = await prisma.mediaFile.findMany({ where: { mediaId } });
    expect(files).toHaveLength(phoneCompanions.length);
    for (const { role, bytes } of phoneCompanions) {
      const file = files.find((file) => file.role === role);
      assert.isDefined(file);
      expect(file.hash).toBe(sha256(bytes));
      expect(await readFile(join(tempDir, 'storage', file.path))).toEqual(Buffer.from(bytes));
    }
    const receipts = await prisma.deviceMediaReceipt.findMany({ where: identity });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ id: receiptId, mediaId, state: 'active' });
    expect(receipts[0].manifest).toHaveLength(manifest.length);
    expect(receipts[0].manifest).toEqual(expect.arrayContaining(manifest));
  }
});

it.each([2 ** 31, 10 * 2 ** 30])('stores and returns a numeric media size of %i bytes', async (size) => {
  const { prisma, galleryRequest, createMedia } = device;
  const media = await createMedia({ main: `large video metadata ${size}` });
  await prisma.mediaFile.update({ where: { id: media.files[0].id }, data: { size } });
  expect(await expectJson(200, galleryRequest(`/photo/${media.id}/info`, 'GET'))).toMatchObject({
    files: [{ size }],
  });
});

it('rejects oversized multipart chunks without advancing the upload and accepts the exact limit', async () => {
  const { prisma, openUpload, sendUploadChunk } = device;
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
  const { prisma, tempDir, baseUrl, token, galleryRequest, openUpload, requestFinalize, finalizeUpload } = device;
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
  const { mediaId } = await finalizeUpload(session.id);
  const stored = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
  expect(sha256(await readFile(join(tempDir, 'storage', stored.path)))).toBe(sha256(content));
  const changedInput = { ...input, id: 'direct-changed', filename: 'direct-changed.jpg', content: 'expected' };
  const changed = await openUpload(changedInput);
  await expectStatus(201, send(changed, 'modified'));
  await expectStatus(409, requestFinalize(changed.id));
  expect(await prisma.deviceMediaReceipt.count({ where: { assetId: 'direct-changed' } })).toBe(0);
  expect((await openUpload(changedInput)).components[0].bytesReceived).toBe(0);
  await expectStatus(201, send(changed, changedInput.content));
  expect(await finalizeUpload(changed.id)).toMatchObject({ outcome: 'committed' });
});

it('resumes a disconnected direct upload at the persisted byte offset', async () => {
  const { baseUrl, token, stagingRoot, openUpload, sendUploadChunk, finalizeUpload } = device;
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
  expect(await finalizeUpload(session.id)).toMatchObject({ outcome: 'committed' });
});

it('resets only the damaged component if a partially uploaded file disappears', async () => {
  const { stagingRoot, openUpload, sendUploadChunk, finalizeUpload } = device;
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
  expect(await finalizeUpload(id)).toMatchObject({ outcome: 'committed' });
});

it('returns the original creation key on retry only for the verified observation that created the copy', async () => {
  const { prisma, checkAssets, startUpload, stageUpload, finalizeUpload } = device;
  const content = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'lime' } })
    .jpeg()
    .toBuffer();
  const input = { id: 'lost-commit', filename: 'lost-commit.jpg', content };
  const creationKey = sha256('first run');
  const session = await stageUpload(input);
  const committed = await finalizeUpload(session, { creationKey });
  expect(committed).toMatchObject({ outcome: 'committed', creationKey });
  expect(await startUpload(input)).toEqual(committed);
  expect(await finalizeUpload(session, { creationKey: sha256('retry') })).toEqual(committed);

  const asset = { sourceId: 'camera', assetId: input.id, components: manifestFor(input.content) };
  const installation = 'installation-' + input.id;
  const checked = await checkAssets([asset, { ...asset, assetId: 'another' }], installation);
  expect(checked[0]).toMatchObject({ status: 'on-server', verifiedComponents: 1, creationKey });
  expect(checked[1]).not.toHaveProperty('creationKey');
  expect((await checkAssets([asset]))[0]).not.toHaveProperty('creationKey');
  const pair = { ...asset, components: manifestFor(input.content, 'missing companion') };
  expect((await checkAssets([pair], installation))[0]).not.toHaveProperty('creationKey');
  expect(await prisma.media.count({ where: { files: { some: { hash: sha256(input.content) } } } })).toBe(1);
  expect(await prisma.deviceMediaReceipt.count({ where: { mediaId: committed.mediaId, state: 'active' } })).toBe(1);
});

it('refuses to replay an old success after an original changes or goes to Trash', async () => {
  const { prisma, tempDir, changePhoto, requestStart, startUpload, requestFinalize, commitUpload } = device;
  const input = { id: 'stale-reply', filename: 'stale-reply.jpg', content: 'old bytes' };
  const { mediaId, sessionId } = await commitUpload(input);
  const row = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
  const file = join(tempDir, 'storage', row.path);
  await writeFile(file, 'new bytes');
  await utimes(file, 1, 1);
  await expectStatus(409, requestFinalize(sessionId));
  await writeFile(file, input.content);
  await changePhoto(mediaId, 'trash');
  await expectStatus(409, requestStart(input));
  await expectStatus(409, requestFinalize(sessionId));
  await changePhoto(mediaId, 'restore');
  expect(await startUpload(input)).toMatchObject({ outcome: 'committed', mediaId });
});

it('does not credit a run for content that appeared between start and finalize', async () => {
  const { prisma, createMedia, startUpload, stageUpload, finalizeUpload } = device;
  const input = { id: 'concurrent-match', filename: 'concurrent.jpg', content: 'concurrent existing bytes' };
  const session = await stageUpload(input);
  const media = await createMedia({ main: input.content });
  const result = await finalizeUpload(session, { creationKey: sha256('second run') });
  expect(result).toMatchObject({ outcome: 'committed', mediaId: media.id, creationKey: null });
  expect(await startUpload(input)).toEqual(result);
  expect(await prisma.media.count({ where: { files: { some: { hash: sha256(input.content) } } } })).toBe(1);
  expect(await prisma.deviceMediaReceipt.count({ where: { mediaId: media.id, state: 'active' } })).toBe(1);
});

it('resumes acknowledged chunks and deduplicates complete manifests with separate receipts and placement', async () => {
  const {
    prisma,
    tempDir,
    userId,
    personalShelfId,
    galleryRequest,
    createAlbum,
    stagingRoot,
    startUpload,
    openUpload,
    sendUploadChunk,
    finalizeUpload,
    commitUpload,
  } = device;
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
  const first = () => expectJson(201, sendUploadChunk(session.id, componentId, 0, firstChunk));
  for (const response of await Promise.all([first(), first()])) {
    expect(response).toMatchObject({ bytesReceived: firstChunk.length });
  }
  await appendFile(join(stagingRoot(session.id), `0-${componentId}`), 'unacked');
  await expectStatus(201, sendUploadChunk(session.id, componentId, firstChunk.length, main.slice(firstChunk.length)));
  const finalized = await finalizeUpload(session.id);
  expect(finalized).toMatchObject({ outcome: 'committed' });

  const committed = await prisma.media.findFirstOrThrow({
    where: { shelfId: personalShelfId, files: { some: { hash: sha256(main) } } },
    include: { files: true },
  });
  expect(committed.path).toContain(`${personalShelfId}/_media/2024/02/`);
  expect(await readFile(join(tempDir, 'storage', committed.files[0].path), 'utf8')).toBe(main);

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
  expect(duplicate).toMatchObject({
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
  expect(await expectJson(201, lookup([]))).toEqual({ available: true, photoIds: [] });
  expect(await expectJson(201, lookup([committed.id, 'not-in-album']))).toEqual({
    available: true,
    photoIds: [committed.id],
  });
  await expectStatus(400, lookup(Array(101).fill(committed.id)));
  await prisma.album.update({ where: { id: album.id }, data: { deletedAt: new Date() } });
  expect(await expectJson(201, lookup([committed.id]))).toEqual({ available: false, photoIds: [] });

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
  const { prisma, personalShelfId, stageUpload, finalizeUpload } = device;
  const content = 'same content on two devices';
  const sessions = await Promise.all(
    ['one', 'two'].map((suffix) =>
      stageUpload({ id: 'parallel-duplicate-' + suffix, filename: 'duplicate-' + suffix + '.jpg', content })
    )
  );
  const results = await Promise.all(sessions.map((id) => finalizeUpload(id)));
  expect(results[0].outcome).toBe('committed');
  expect(results[1]).toMatchObject({ outcome: 'committed', mediaId: results[0].mediaId });
  expect(results[0].receiptId).not.toBe(results[1].receiptId);
  expect(await prisma.media.count({ where: { shelfId: personalShelfId, hash: sha256(content) } })).toBe(1);
});

it('commits three independent uploads concurrently to one account and album exactly once', async () => {
  const { prisma, tempDir, userId, personalShelfId, createAlbum, stageUpload, finalizeUpload } = device;
  const album = await createAlbum('Concurrent uploads');
  const contents = ['concurrent one', 'concurrent two', 'concurrent three'];
  const sessions = await Promise.all(
    contents.map(async (content, index) => {
      const id = `parallel-${index}`;
      return stageUpload({ id, filename: `${id}.jpg`, content, albumId: album.id }, 5);
    })
  );
  const results = await Promise.all(sessions.map((id) => finalizeUpload(id)));
  for (const [index, result] of results.entries()) {
    expect(result).toMatchObject({ outcome: 'committed', placement: 'placed' });
    expect(await finalizeUpload(sessions[index])).toEqual(result);
    const media = await prisma.media.findMany({
      where: { ownerId: userId, shelfId: personalShelfId, hash: sha256(contents[index]) },
      include: { albums: true, files: true },
    });
    expect(media).toMatchObject([{ id: result.mediaId, albums: [{ id: album.id }] }]);
    expect(await prisma.deviceMediaReceipt.findMany({ where: { userId, assetId: `parallel-${index}` } })).toMatchObject(
      [{ id: result.receiptId, mediaId: result.mediaId, state: 'active' }]
    );
    const original = join(tempDir, 'storage', media[0].files[0].path);
    expect(await readFile(original, 'utf8')).toBe(contents[index]);
  }
});

it('restarts expired partial uploads and preserves completed replies past the staging deadline', async () => {
  const { prisma, deviceMediaUpload, startUpload, openUpload, sendUploadChunk, requestFinalize, commitUpload } = device;
  const input = { id: 'expired-resume', filename: 'expired-resume.jpg', content: 'expired resume bytes' };
  const session = await openUpload(input);
  await expectStatus(201, sendUploadChunk(session.id, session.components[0].id, 0, 'expired'));
  const expire = () =>
    prisma.deviceMediaUploadSession.update({
      where: { id: session.id },
      data: { expiresAt: new Date(0) },
    });
  await expire();
  await expectStatus(409, requestFinalize(session.id));
  expect(await openUpload(input)).toMatchObject({
    id: session.id,
    status: 'open',
    components: [{ bytesReceived: 0 }],
  });
  const { result } = await commitUpload(input);
  await expire();
  await deviceMediaUpload.cleanupExpiredUploads();
  expect(await startUpload(input)).toEqual(result);
});

it('cleans up expired sessions and orphaned staging while preserving active uploads', async () => {
  const { prisma, deviceMediaUpload, stagingRoot, startUpload, openUpload, sendUploadChunk } = device;
  await expect(stat(stagingRoot('startup-orphan'))).rejects.toMatchObject({ code: 'ENOENT' });
  const open = async (id: string) => {
    const session = await openUpload({ id, filename: `${id}.jpg`, content: `${id} bytes` });
    await expectStatus(201, sendUploadChunk(session.id, session.components[0].id, 0, id));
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
  expect(restarted).toMatchObject({
    outcome: 'upload',
    session: { components: [{ bytesReceived: 0 }] },
  });
});

it('requires explicit rebackup after purge and rejects invalid upload identities', async () => {
  const { prisma, galleryRequest, createOtherShelf, changePhoto, requestStart, startUpload, commitUpload } = device;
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
  expect(blocked).toMatchObject({
    outcome: 'blocked',
    errorKey: 'api.deviceMediaBackupAgainRequired',
  });

  await expectStatus(400, requestStart({ ...retry, allowDeletionOverride: 'false' as unknown as boolean }));
  await commitUpload({ ...retry, allowDeletionOverride: true });

  const invalidPath = await requestStart({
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
        sha256: sha256('oversized'),
        size: 10_737_418_241,
      },
    ],
  });
  expect(oversized.status).toBe(400);

  const otherShelf = await createOtherShelf('Unshared');
  const inaccessibleAlbum = await prisma.album.create({
    data: { name: 'Inaccessible', ownerId: otherShelf.ownerId, shelfId: otherShelf.id },
    select: { id: true },
  });
  await expectStatus(
    404,
    requestStart({
      id: 'inaccessible-album',
      filename: 'inaccessible-album.jpg',
      content: 'album permission',
      albumId: inaccessibleAlbum.id,
    })
  );
});

it('keeps bytes committed and reports target-album deletion independently', async () => {
  const { prisma, createAlbum, openUpload, sendUploadChunk, finalizeUpload } = device;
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
  await expectStatus(201, sendUploadChunk(session.id, session.components[0].id, 0, content));
  const finalized = await finalizeUpload(session.id);
  expect(finalized).toMatchObject({
    outcome: 'committed',
    placement: 'not-in-target-album',
  });
});
