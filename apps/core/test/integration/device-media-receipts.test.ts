import type { DeviceMediaAssetCheckRequest, DeviceMediaHashCheckResult } from '@repo/shared/server';
import { readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { expectJson, expectStatus } from '../fixtures/core';
import { type DeviceMediaFixture, startDeviceMedia, manifestFor } from '../fixtures/device-media';

let device: DeviceMediaFixture;

beforeAll(async () => {
  device = await startDeviceMedia();
}, 180_000);

const transferStep = (step: string, body: object, status = 201) =>
  expectJson(status, device.galleryRequest('/transfer/' + step, 'POST', body));

async function prepareMove(mediaId: string, destinationShelfId: string) {
  const { shelfId, updatedAt } = await device.prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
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

function recreateIndex(media: Awaited<ReturnType<DeviceMediaFixture['createMedia']>>, available: boolean) {
  const { prisma, userId, personalShelfId } = device;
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

async function expectIndependentChecks(
  assets: DeviceMediaAssetCheckRequest[],
  expected: Omit<DeviceMediaHashCheckResult, 'sourceId' | 'assetId' | 'requiredComponents'>[]
) {
  const { personalShelfId, checkAssets } = device;
  const results = assets.map(({ sourceId, assetId, components }, index) => ({
    sourceId,
    assetId,
    requiredComponents: components.length,
    ...(expected[index].mediaId && { shelfId: personalShelfId, contentVersion: expect.stringMatching(/^[\w-]{43}$/) }),
    ...expected[index],
  }));
  for (const [index, asset] of assets.entries()) {
    expect(await checkAssets([asset])).toEqual([results[index]]);
  }
  expect(await checkAssets(assets)).toEqual(results);
  expect(await checkAssets([...assets].reverse())).toEqual([...results].reverse());
}

it('verifies repeated batches without rewriting unchanged receipts', async () => {
  const { prisma, tempDir, deviceMedia, backedUpPhoto, checkAssets } = device;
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
    const results = await checkAssets(batch);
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
  const { prisma, createMedia, requestCheck, startUpload } = device;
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
  await expectStatus(400, requestCheck([a, a]));
  const started = await startUpload({ id: b.assetId, filename: 'unrelated.jpg', content: 'unrelated new photo' });
  expect(started).toMatchObject({ outcome: 'upload' });
});

it('distinguishes overlapping manifests by role and requires the whole pair on one candidate', async () => {
  const { tempDir, createMedia } = device;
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
  const { deviceMedia, createOtherShelf, createMedia, requestCheck } = device;
  const main = 'shared main bytes';
  const companion = 'shared companion bytes';
  const personal = await createMedia({ main, pairedVideo: companion });
  const shared = await createOtherShelf('Readable', 'read');
  const sharedMedia = await createMedia({
    shelfId: shared.id,
    ownerId: shared.ownerId,
    main: 'shared-only',
    pairedVideo: 'shared-only-pair',
  });
  const sharedManifest = manifestFor('shared-only', 'shared-only-pair');
  await deviceMedia.commitReceipt({
    userId: shared.ownerId,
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
  const { prisma, userId, deviceMedia, createOtherShelf, createMedia, requestCheck, checkAssets } = device;
  const movedShelf = await createOtherShelf('Private');
  const moved = await createMedia({ shelfId: movedShelf.id, ownerId: movedShelf.ownerId, main: 'moved bytes' });
  await deviceMedia.commitReceipt({
    userId,
    installationId: 'old-installation',
    sourceId: 'camera',
    assetId: 'moved',
    manifest: manifestFor('moved bytes'),
    mediaId: moved.id,
  });

  const asset = { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') };
  const inaccessibleBody = await expectJson(201, requestCheck([asset]));
  expect(inaccessibleBody).toMatchObject({ results: [{ status: 'unknown' }] });
  expect(JSON.stringify(inaccessibleBody)).not.toContain(movedShelf.id);
  expect(JSON.stringify(inaccessibleBody)).not.toContain(moved.path);

  await prisma.shelfMember.create({ data: { shelfId: movedShelf.id, userId, access: 'read' } });
  expect(await checkAssets([asset])).toMatchObject([{ status: 'on-server', mediaId: moved.id }]);
});

it('pairs a phone backup only after verified local move cleanup and keeps Personal excluded', async () => {
  const { prisma, tempDir, userId, createOtherShelf, changePhoto, checkAssets, startUpload, commitUpload } = device;
  const shelf = await createOtherShelf('Family', 'edit');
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
  const check = async () => (await checkAssets([asset], 'installation-' + input.id))[0];
  const { id, ticket, signature } = await prepareMove(mediaId, shelf.id);
  await transferStep('complete', { ticket, signature: 'A'.repeat(86) }, 409);
  expect(await check()).toMatchObject({ status: 'on-server', mediaId });
  expect(await check()).not.toHaveProperty('movedTo');
  await transferStep('complete', { ticket, signature });
  const movedTo = { mediaId: id, shelfId: shelf.id, contentVersion: expect.stringMatching(/^[\w-]{43}$/) };
  expect(await check()).toMatchObject({ status: 'in-server-trash', mediaId, receiptId, movedTo });
  expect(await startUpload({ ...input, id: 'moved-background' })).toMatchObject({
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
  expect(await startUpload({ ...input, id: 'after-purge' })).toMatchObject({
    outcome: 'committed',
    mediaId: again.mediaId,
  });
});

it('follows consecutive verified moves and forgets a purged destination without restarting sync', async () => {
  const { prisma, userId, changePhoto, checkAssets, startUpload, commitUpload } = device;
  const input = { id: 'moved-twice', filename: 'twice.jpg', content: 'moved twice' };
  const { mediaId, receiptId } = await commitUpload(input);
  const asset = { sourceId: 'camera', assetId: input.id, components: manifestFor(input.content) };
  const check = async () => (await checkAssets([asset]))[0];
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
  expect(await startUpload({ ...input, id: 'after-last-purge' })).toMatchObject({
    errorKey: 'api.deviceMediaBackupAgainRequired',
  });
});

it('keeps an explicit new backup when the old Personal original is later purged', async () => {
  const { changePhoto, backedUpPhoto, checkAssets, commitUpload } = device;
  const input = { id: 'chosen', filename: 'chosen.jpg', content: 'chosen again' };
  const { media, asset } = await backedUpPhoto(input.content, 'installation-chosen', input.id);
  await changePhoto(media.id, 'trash');
  const again = await commitUpload({ ...input, allowDeletionOverride: true });
  await changePhoto(media.id, 'purge');
  expect(await checkAssets([asset])).toMatchObject([{ status: 'on-server', mediaId: again.mediaId }]);
});

it('never applies a personal Trash receipt to a matching shared photo during a check', async () => {
  const { prisma, createOtherShelf, changePhoto, createMedia, backedUpPhoto, checkAssets } = device;
  const main = 'private trash and shared copy';
  const { media, receipt, asset } = await backedUpPhoto(main, 'private-trash');
  await changePhoto(media.id, 'trash');
  await prisma.media.delete({ where: { id: media.id } });
  const shelf = await createOtherShelf('Shared', 'read');
  const copy = await createMedia({ shelfId: shelf.id, ownerId: shelf.ownerId, main });
  const [result] = await checkAssets([asset]);
  expect(result.status).toBe('in-server-trash');
  expect(result).not.toHaveProperty('mediaId');
  expect(await prisma.media.findUnique({ where: { id: copy.id } })).toMatchObject({ deletedAt: null });
  expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
    mediaId: media.id,
  });
});

it('preserves receipt lifecycle through Trash, purge, and recreated index rows', async () => {
  const { prisma, tempDir, userId, personalShelfId, deviceMedia, changePhoto, backedUpPhoto, checkAssets } = device;
  const main = 'trash and purge';
  const { media, receipt, asset } = await backedUpPhoto(main, 'device', 'lifecycle');
  const manifest = asset.components;
  const marker = { userId, manifestKey: receipt.manifestKey };
  await changePhoto(media.id, 'trash');
  expect(await checkAssets([asset])).toMatchObject([{ status: 'in-server-trash', receiptId: receipt.id }]);

  await changePhoto(media.id, 'purge');
  expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
    state: 'purged',
    mediaId: media.id,
  });
  expect(await prisma.deviceMediaDeletionMarker.count({ where: marker })).toBe(1);
  await expect(stat(join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`))).rejects.toThrow();

  const recreated = await recreateIndex(media, false);
  expect(recreated.id).not.toBe(media.id);
  expect(await checkAssets([{ sourceId: 'new-install', assetId: 'same', components: manifest }])).toMatchObject([
    { status: 'deleted-on-server' },
  ]);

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
  const { prisma, createMedia, backedUpPhoto, checkAssets } = device;
  const main = 'reset-safe bytes';
  const { media: original, receipt, asset } = await backedUpPhoto(main, 'reset-device', 'reset-safe');
  await prisma.media.delete({ where: { id: original.id } });

  expect(await checkAssets([asset])).toMatchObject([{ status: 'unknown' }]);

  const recreated = await recreateIndex(original, true);
  expect(await checkAssets([asset])).toMatchObject([{ status: 'on-server', mediaId: recreated.id }]);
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
  const { prisma, tempDir, deviceMedia, createMedia, backedUpPhoto } = device;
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
  const { tempDir, personalShelfId, backedUpPhoto, checkAssets, startUpload } = device;
  const main = 'same length old';
  const replacement = 'same length new';
  expect(Buffer.byteLength(main)).toBe(Buffer.byteLength(replacement));
  const { media, asset } = await backedUpPhoto(main, 'changed-device', 'changed');
  const storedPath = join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`);
  const expectUnknown = async () => {
    expect(await checkAssets([asset], 'changed-device')).toMatchObject([{ status: 'unknown', verifiedComponents: 0 }]);
  };
  await writeFile(storedPath, replacement);
  const later = new Date(Date.now() + 60_000);
  await utimes(storedPath, later, later);
  await expectUnknown();
  await utimes(storedPath, 1, 1);
  await expectUnknown();
  const started = await startUpload({ id: 'existing-stat-match', filename: 'same-size.jpg', content: main });
  expect(started).toMatchObject({ outcome: 'blocked', errorKey: 'api.deviceMediaBackupUnverifiable' });

  await writeFile(storedPath, replacement.slice(1));
  await expectUnknown();
  await rm(storedPath);
  await expectUnknown();
});

it('reuses one verified physical manifest across duplicate source observations and installations', async () => {
  const { tempDir, personalShelfId, backedUpPhoto } = device;
  const main = 'one physical copy';
  const { media, receipt } = await backedUpPhoto(main, 'first-installation', 'first-location');
  const asset = { sourceId: 'downloads', assetId: 'second-location', components: manifestFor(main) };
  const expected = { status: 'on-server', mediaId: media.id, receiptId: receipt.id, verifiedComponents: 1 } as const;
  await expectIndependentChecks([asset, { ...asset, sourceId: 'camera' }], [expected, expected]);
  expect(await readFile(join(tempDir, 'storage', personalShelfId, `${media.stemKey}.jpg`), 'utf8')).toBe(main);
});
