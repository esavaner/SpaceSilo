import type { GalleryScanRequest, GalleryScanResponse } from '@repo/shared/server';
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { mediaFileVersion } from '#build/common/media-assets';
import {
  type CoreFixture,
  expectJson,
  expectStatus,
  httpRequest,
  setupTransferShelves,
  sha256,
  startCore,
} from '../fixtures/core';

let prisma: CoreFixture['prisma'];
let tempDir: string;
let scanUrl: string;
let team: Awaited<ReturnType<typeof setupTransferShelves>>;

beforeAll(async () => {
  const fixture = await startCore();
  ({ prisma, tempDir } = fixture);
  scanUrl = fixture.apiUrl + '/gallery/scan';
  team = await setupTransferShelves(fixture, ['shared-shelf']);
}, 120_000);

async function createAlbum(mediaId: string) {
  const album = await prisma.album.create({
    data: { name: 'Scanned', ownerId: team.userId, shelfId: 'shared-shelf', media: { connect: { id: mediaId } } },
  });
  return album.id;
}

async function scanGallery(body?: GalleryScanRequest) {
  const start = httpRequest(scanUrl, { token: team.owner, method: 'POST', body });
  expect(await expectJson(201, start)).toMatchObject({ status: 'running' });
  return vi.waitUntil(
    async () => {
      const status: GalleryScanResponse = await expectJson(
        200,
        httpRequest(scanUrl + '/status', { token: team.owner })
      );
      return status.status === 'running' ? undefined : status;
    },
    { interval: 25, timeout: 15_000 }
  );
}

it('scans only known shelf roots and reports reserved or unknown roots', async () => {
  const shelfRoot = join(tempDir, 'storage', 'shared-shelf', 'collection', 'nested');
  const backupRoot = join(tempDir, 'storage', '_backups', 'source', 'photos');
  const unknownRoot = join(tempDir, 'storage', 'unknown-root');
  await Promise.all([
    mkdir(shelfRoot, { recursive: true }),
    mkdir(backupRoot, { recursive: true }),
    mkdir(unknownRoot, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(shelfRoot, 'scan-photo.bin'), 'scanned shelf data'),
    writeFile(join(shelfRoot, 'first-copy.bin'), 'new duplicate in one scan'),
    writeFile(join(shelfRoot, 'second-copy.bin'), 'new duplicate in one scan'),
    writeFile(join(shelfRoot, 'sidecar-photo.jpg'), 'image data'),
    writeFile(join(shelfRoot, 'sidecar-photo.jpg.xmp'), 'sidecar data'),
    writeFile(join(backupRoot, 'private-backup.bin'), 'reserved backup data'),
    writeFile(join(unknownRoot, 'unknown.bin'), 'unknown data'),
  ]);
  await link(join(backupRoot, 'private-backup.bin'), join(shelfRoot, 'linked-backup.bin'));

  await expectStatus(403, httpRequest(scanUrl, { token: team.token, method: 'POST' }));
  await expectStatus(403, httpRequest(scanUrl + '/status', { token: team.token }));
  const report = await scanGallery();
  expect(report.status).toBe('completed');
  expect(report.reservedRoots).toEqual(expect.arrayContaining(['_backups']));
  expect(report.unknownRoots).toContain('unknown-root');
  expect(report.failures.length).toBe(0);
  expect(report.sidecarFiles).toBeGreaterThan(0);
  expect(report.imageFiles + report.sidecarFiles + report.otherFiles).toBe(report.totalFiles);
  expect(await prisma.mediaFile.findFirst({ where: { originalName: 'linked-backup.bin' } })).toBeNull();
  expect(
    await prisma.mediaFile.count({
      where: { originalName: { in: ['first-copy.bin', 'second-copy.bin'] }, available: true },
    })
  ).toBe(1);

  const indexed = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/collection/nested/scan-photo.bin' },
    include: { media: true },
  });
  const scannedMediaId = indexed.media.id;
  expect(indexed.media.shelfId).toBe('shared-shelf');
  expect(indexed.media.stemKey).toBe('collection/nested/scan-photo');
  expect(
    await prisma.mediaFile.findFirst({
      where: { path: { startsWith: '_backups' } },
    })
  ).toBeNull();

  const albumId = await createAlbum(scannedMediaId);
  const movedPath = join(tempDir, 'storage', 'shared-shelf', 'collection', 'scan-photo.bin');
  await rename(join(shelfRoot, 'scan-photo.bin'), movedPath);

  const movedReport = await scanGallery();
  expect(movedReport.movedFiles).toBeGreaterThan(0);
  const moved = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/collection/scan-photo.bin' },
  });
  expect(moved.mediaId).toBe(scannedMediaId);
  const preservedAlbum = await prisma.album.findUniqueOrThrow({
    where: { id: albumId },
    include: { media: { where: { id: scannedMediaId }, select: { id: true } } },
  });
  expect(preservedAlbum.media).toEqual([{ id: scannedMediaId }]);

  await prisma.mediaFile.deleteMany({ where: { mediaId: scannedMediaId } });
  const rebuiltReport = await scanGallery();
  expect(rebuiltReport.movedFiles).toBeGreaterThan(0);
  const rebuilt = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/collection/scan-photo.bin' },
  });
  expect(rebuilt.mediaId).toBe(scannedMediaId);

  const incrementalReport = await scanGallery();
  expect(incrementalReport.skippedFiles).toBeGreaterThan(0);

  await writeFile(movedPath, 'changed scanned shelf data with a different size');
  const changedReport = await scanGallery();
  expect(changedReport.indexedFiles).toBeGreaterThan(0);
  const changed = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/collection/scan-photo.bin' },
  });
  expect(changed.mediaId).toBe(scannedMediaId);
  expect(changed.hash).toBe(sha256('changed scanned shelf data with a different size'));

  await rm(movedPath, { force: true });
  await scanGallery();
  const unavailable = await prisma.mediaFile.findFirstOrThrow({ where: { id: changed.id } });
  expect(unavailable.available).toBe(false);
  expect(await prisma.media.findUnique({ where: { id: scannedMediaId } })).not.toBeNull();
}, 120_000);

it('supports index, organization, reset, and reset-and-organize scans safely', async () => {
  const shelfRoot = join(tempDir, 'storage', 'shared-shelf');
  const indexSource = join(shelfRoot, 'index');
  const collisionOneSource = join(shelfRoot, 'collision-a');
  const collisionTwoSource = join(shelfRoot, 'collision-b');
  const failureSource = join(shelfRoot, 'failure');
  const partialSource = join(shelfRoot, 'partial');
  await Promise.all([
    mkdir(indexSource, { recursive: true }),
    mkdir(collisionOneSource, { recursive: true }),
    mkdir(collisionTwoSource, { recursive: true }),
    mkdir(failureSource, { recursive: true }),
    mkdir(partialSource, { recursive: true }),
  ]);

  await Promise.all([
    writeFile(join(indexSource, 'sidecar.jpg'), 'sidecar main'),
    writeFile(join(indexSource, 'sidecar.jpg.xmp'), 'sidecar metadata'),
    writeFile(join(collisionOneSource, 'collision.bin'), 'collision one'),
    writeFile(join(collisionTwoSource, 'collision.bin'), 'collision two'),
    writeFile(join(failureSource, 'failure.jpg'), 'failure main'),
    writeFile(join(failureSource, 'failure.jpg.xmp'), 'failure sidecar'),
    writeFile(join(partialSource, 'partial.bin'), 'partial physical move'),
  ]);

  const indexReport = await scanGallery();
  expect(indexReport.status).toBe('completed');
  expect(indexReport.mode).toBe('index');
  expect(indexReport.reset).toBe(false);
  expect(indexReport.movedItems).toBe(0);
  expect(indexReport.collisionRenamedItems).toBe(0);

  expect(await readFile(join(indexSource, 'sidecar.jpg'), 'utf8')).toBe('sidecar main');
  expect(await readFile(join(indexSource, 'sidecar.jpg.xmp'), 'utf8')).toBe('sidecar metadata');
  expect(await readFile(join(collisionOneSource, 'collision.bin'), 'utf8')).toBe('collision one');
  expect(await readFile(join(failureSource, 'failure.jpg'), 'utf8')).toBe('failure main');

  const sidecarMain = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/index/sidecar.jpg' },
    include: { media: { include: { files: true } } },
  });
  const sidecarMediaId = sidecarMain.media.id;
  const sidecarFileIds = sidecarMain.media.files.map((file) => file.id).sort();

  const collisionFiles = await prisma.mediaFile.findMany({
    where: {
      originalName: 'collision.bin',
      media: { shelfId: 'shared-shelf' },
      path: {
        in: ['shared-shelf/collision-a/collision.bin', 'shared-shelf/collision-b/collision.bin'],
      },
    },
    select: { id: true, mediaId: true },
  });
  expect(collisionFiles).toHaveLength(2);

  const failureMain = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/failure/failure.jpg' },
    include: { media: { include: { files: true } } },
  });
  const failureMediaId = failureMain.media.id;
  const failureSidecar = failureMain.media.files.find((file) => file.path.endsWith('.jpg.xmp'));
  expect(failureSidecar).toBeDefined();
  const failureSidecarFileId = failureSidecar!.id;
  const failureFileIds = failureMain.media.files.map((file) => file.id).sort();

  await prisma.mediaFile.update({
    where: { id: failureSidecarFileId },
    data: { originalName: '../broken.xmp' },
  });

  const partialMain = await prisma.mediaFile.findFirstOrThrow({
    where: { path: 'shared-shelf/partial/partial.bin' },
  });
  const partialMediaId = partialMain.mediaId;
  const partialFileId = partialMain.id;

  const ids = [sidecarMediaId, failureMediaId, partialMediaId, ...collisionFiles.map((file) => file.mediaId)];
  await prisma.media.updateMany({
    where: { id: { in: ids } },
    data: { capturedAt: new Date('2023-04-15T12:00:00.000Z') },
  });
  const albumId = await createAlbum(sidecarMediaId);

  const partialTargetStored = 'shared-shelf/_media/2023/04/partial.bin';
  const partialTarget = join(shelfRoot, '_media', '2023', '04', 'partial.bin');
  await mkdir(dirname(partialTarget), { recursive: true });
  await rename(join(partialSource, 'partial.bin'), partialTarget);

  const organizedReport = await scanGallery({
    mode: 'index-and-organize',
  });
  expect(organizedReport.status).toBe('completed');
  expect(organizedReport.mode).toBe('index-and-organize');
  expect(organizedReport.reset).toBe(false);
  expect(organizedReport.movedItems).toBeGreaterThan(0);
  expect(organizedReport.collisionRenamedItems).toBeGreaterThan(0);
  expect(organizedReport.skippedItems).toBeGreaterThan(0);
  expect(organizedReport.movedFiles).toBeGreaterThan(0);
  expect(organizedReport.failedItems).toBeGreaterThan(0);
  expect(organizedReport.failures.length).toBeGreaterThan(0);

  const storedAbsolute = (storedPath: string) => join(tempDir, 'storage', ...storedPath.split('/'));
  const expectPair = async (id: string, fileIds: string[], path: string) => {
    const media = await prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true } });
    expect(media.path).toBe(path);
    expect(media.files.map((file) => file.id).sort()).toEqual(fileIds);
    expect(media.files.map((file) => file.path).sort()).toEqual([path, path + '.xmp']);
    for (const file of media.files) {
      const stats = await lstat(storedAbsolute(file.path), { bigint: true });
      expect(stats.isFile()).toBe(true);
      expect(file.fileVersion).toBe(mediaFileVersion(stats));
    }
  };
  await expectPair(sidecarMediaId, sidecarFileIds, 'shared-shelf/_media/2023/04/sidecar.jpg');

  const albumWithSidecar = await prisma.album.findUniqueOrThrow({
    where: { id: albumId },
    include: { media: { where: { id: sidecarMediaId }, select: { id: true } } },
  });
  expect(albumWithSidecar.media).toEqual([{ id: sidecarMediaId }]);

  const organizedCollisions = await Promise.all(
    collisionFiles.map((item) =>
      prisma.media.findUniqueOrThrow({ where: { id: item.mediaId }, include: { files: true } })
    )
  );
  const collisionPaths = organizedCollisions.map((media) => media.path);
  expect(collisionPaths).toHaveLength(2);
  expect(collisionPaths).toEqual(
    expect.arrayContaining([
      'shared-shelf/_media/2023/04/collision.bin',
      'shared-shelf/_media/2023/04/collision (1).bin',
    ])
  );
  expect(organizedCollisions.flatMap((media) => media.files.map((file) => file.id)).sort()).toEqual(
    collisionFiles.map((item) => item.id).sort()
  );
  for (const media of organizedCollisions) {
    expect(media.files).toHaveLength(1);
    expect(media.files[0].path).toBe(media.path);
    expect((await lstat(storedAbsolute(media.path))).isFile()).toBe(true);
  }

  await expectPair(failureMediaId, failureFileIds, 'shared-shelf/failure/failure.jpg');

  const reconciledPartial = await prisma.media.findUniqueOrThrow({
    where: { id: partialMediaId },
    include: { files: true },
  });
  expect(reconciledPartial.path).toBe(partialTargetStored);
  expect(reconciledPartial.files).toHaveLength(1);
  expect(reconciledPartial.files[0].id).toBe(partialFileId);
  expect(reconciledPartial.files[0].path).toBe(partialTargetStored);
  expect((await lstat(partialTarget)).isFile()).toBe(true);

  await prisma.mediaFile.update({
    where: { id: failureSidecarFileId },
    data: { originalName: 'failure.jpg.xmp' },
  });
  const retryReport = await scanGallery({
    mode: 'index-and-organize',
  });
  expect(retryReport.status).toBe('completed');
  expect(retryReport.mode).toBe('index-and-organize');
  expect(retryReport.reset).toBe(false);
  expect(retryReport.failedItems).toBe(0);
  expect(retryReport.failures.length).toBe(0);
  expect(retryReport.movedItems).toBeGreaterThan(0);

  await expectPair(failureMediaId, failureFileIds, 'shared-shelf/_media/2023/04/failure.jpg');

  const resetSource = join(shelfRoot, 'reset');
  await mkdir(resetSource, { recursive: true });
  await Promise.all([
    writeFile(join(resetSource, 'reset.jpg'), 'reset main'),
    writeFile(join(resetSource, 'reset.jpg.xmp'), 'reset metadata'),
  ]);

  const resetIndexReport = await scanGallery({
    mode: 'index',
    reset: true,
  });
  expect(resetIndexReport).toMatchObject({
    status: 'completed',
    mode: 'index',
    reset: true,
    movedItems: 0,
  });
  expect(resetIndexReport.indexedFiles).toBeGreaterThan(0);
  expect(await prisma.album.count()).toBe(0);
  expect(
    await prisma.mediaFile.findFirst({
      where: { path: 'shared-shelf/reset/reset.jpg' },
    })
  ).not.toBeNull();
  expect((await lstat(join(resetSource, 'reset.jpg'))).isFile()).toBe(true);
  expect((await lstat(join(resetSource, 'reset.jpg.xmp'))).isFile()).toBe(true);

  const resetOrganizeReport = await scanGallery({
    mode: 'index-and-organize',
    reset: true,
  });
  expect(resetOrganizeReport).toMatchObject({
    status: 'completed',
    mode: 'index-and-organize',
    reset: true,
  });
  expect(resetOrganizeReport.movedItems).toBeGreaterThan(0);

  const resetOrganizedMain = await prisma.mediaFile.findFirstOrThrow({
    where: {
      originalName: 'reset.jpg',
      media: { shelfId: 'shared-shelf' },
    },
    include: { media: { include: { files: true } } },
  });
  expect(resetOrganizedMain.path.startsWith('shared-shelf/_media/')).toBe(true);
  expect(resetOrganizedMain.media.files.map((file) => file.path).sort()).toEqual([
    resetOrganizedMain.path,
    `${resetOrganizedMain.path}.xmp`,
  ]);
  for (const file of resetOrganizedMain.media.files) {
    expect((await lstat(storedAbsolute(file.path))).isFile()).toBe(true);
  }
  await expect(lstat(join(resetSource, 'reset.jpg'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(lstat(join(resetSource, 'reset.jpg.xmp'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 120_000);
