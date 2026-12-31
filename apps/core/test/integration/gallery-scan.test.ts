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
import { seedFiles } from '../fixtures/storage';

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

const indexedFile = (path: string) => prisma.mediaFile.findFirstOrThrow({ where: { path } });
const withMedia = (path: string) =>
  prisma.mediaFile.findFirstOrThrow({
    where: { path },
    include: { media: { include: { files: true } } },
  });

async function createAlbum(mediaId: string) {
  const album = await prisma.album.create({
    data: { name: 'Scanned', ownerId: team.userId, shelfId: 'shared-shelf', media: { connect: { id: mediaId } } },
  });
  return album.id;
}

async function scanGallery(body?: GalleryScanRequest) {
  const start = httpRequest(scanUrl, { token: team.owner, method: 'POST', body });
  expect(await expectJson(201, start)).toMatchObject({ status: 'running' });
  const report = await vi.waitUntil(
    async () => {
      const status: GalleryScanResponse = await expectJson(
        200,
        httpRequest(scanUrl + '/status', { token: team.owner })
      );
      return status.status === 'running' ? undefined : status;
    },
    { interval: 25, timeout: 15_000 }
  );
  expect(report).toMatchObject({ status: 'completed', mode: body?.mode ?? 'index', reset: body?.reset ?? false });
  return report;
}

it('scans only known shelf roots and reports reserved or unknown roots', async () => {
  const shelfRoot = join(tempDir, 'storage', 'shared-shelf', 'collection', 'nested');
  await seedFiles(shelfRoot, {
    'scan-photo.bin': 'scanned shelf data',
    'first-copy.bin': 'new duplicate in one scan',
    'second-copy.bin': 'new duplicate in one scan',
    'sidecar-photo.jpg': 'image data',
    'sidecar-photo.jpg.xmp': 'sidecar data',
  });
  const backup = '_backups/source/photos/private-backup.bin';
  const storage = join(tempDir, 'storage');
  await seedFiles(storage, { [backup]: 'reserved backup data', 'unknown-root/unknown.bin': 'unknown data' });
  await link(join(storage, backup), join(shelfRoot, 'linked-backup.bin'));

  await expectStatus(403, httpRequest(scanUrl, { token: team.token, method: 'POST' }));
  await expectStatus(403, httpRequest(scanUrl + '/status', { token: team.token }));
  const report = await scanGallery();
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

  const indexed = await withMedia('shared-shelf/collection/nested/scan-photo.bin');
  const scannedMediaId = indexed.media.id;
  expect(indexed.media.shelfId).toBe('shared-shelf');
  expect(indexed.media.stemKey).toBe('collection/nested/scan-photo');
  expect(await prisma.mediaFile.findFirst({ where: { path: { startsWith: '_backups' } } })).toBeNull();

  const albumId = await createAlbum(scannedMediaId);
  const moved = 'shared-shelf/collection/scan-photo.bin';
  const movedPath = join(storage, moved);
  await rename(join(shelfRoot, 'scan-photo.bin'), movedPath);

  expect((await scanGallery()).movedFiles).toBeGreaterThan(0);
  expect((await indexedFile(moved)).mediaId).toBe(scannedMediaId);
  const preservedAlbum = await prisma.album.findUniqueOrThrow({
    where: { id: albumId },
    include: { media: { where: { id: scannedMediaId }, select: { id: true } } },
  });
  expect(preservedAlbum.media).toEqual([{ id: scannedMediaId }]);

  await prisma.mediaFile.deleteMany({ where: { mediaId: scannedMediaId } });
  expect((await scanGallery()).movedFiles).toBeGreaterThan(0);
  expect((await indexedFile(moved)).mediaId).toBe(scannedMediaId);

  expect((await scanGallery()).skippedFiles).toBeGreaterThan(0);
  const updated = 'changed scanned shelf data with a different size';
  await writeFile(movedPath, updated);
  expect((await scanGallery()).indexedFiles).toBeGreaterThan(0);
  const changed = await indexedFile(moved);
  expect(changed).toMatchObject({ mediaId: scannedMediaId, hash: sha256(updated) });

  await rm(movedPath, { force: true });
  await scanGallery();
  const unavailable = await prisma.mediaFile.findFirstOrThrow({ where: { id: changed.id } });
  expect(unavailable.available).toBe(false);
  expect(await prisma.media.findUnique({ where: { id: scannedMediaId } })).not.toBeNull();
}, 120_000);

it('supports index, organization, reset, and reset-and-organize scans safely', async () => {
  const shelfRoot = join(tempDir, 'storage', 'shared-shelf');
  const sources = {
    'index/sidecar.jpg': 'sidecar main',
    'index/sidecar.jpg.xmp': 'sidecar metadata',
    'collision-a/collision.bin': 'collision one',
    'collision-b/collision.bin': 'collision two',
    'failure/failure.jpg': 'failure main',
    'failure/failure.jpg.xmp': 'failure sidecar',
    'partial/partial.bin': 'partial physical move',
  };
  await seedFiles(shelfRoot, sources);
  expect(await scanGallery()).toMatchObject({ movedItems: 0, collisionRenamedItems: 0 });
  for (const [name, content] of Object.entries(sources)) {
    expect(await readFile(join(shelfRoot, name), 'utf8')).toBe(content);
  }

  const sidecarMain = await withMedia('shared-shelf/index/sidecar.jpg');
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

  const failureMain = await withMedia('shared-shelf/failure/failure.jpg');
  const failureMediaId = failureMain.media.id;
  const failureSidecar = failureMain.media.files.find((file) => file.path.endsWith('.jpg.xmp'));
  expect(failureSidecar).toBeDefined();
  const failureSidecarFileId = failureSidecar!.id;
  const failureFileIds = failureMain.media.files.map((file) => file.id).sort();

  await prisma.mediaFile.update({
    where: { id: failureSidecarFileId },
    data: { originalName: '../broken.xmp' },
  });

  const partialMain = await indexedFile('shared-shelf/partial/partial.bin');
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
  await rename(join(shelfRoot, 'partial', 'partial.bin'), partialTarget);

  const organizedReport = await scanGallery({ mode: 'index-and-organize' });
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
  expect(organizedCollisions.map((media) => media.path).sort()).toEqual([
    'shared-shelf/_media/2023/04/collision (1).bin',
    'shared-shelf/_media/2023/04/collision.bin',
  ]);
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
  const retryReport = await scanGallery({ mode: 'index-and-organize' });
  expect(retryReport.failedItems).toBe(0);
  expect(retryReport.failures.length).toBe(0);
  expect(retryReport.movedItems).toBeGreaterThan(0);

  await expectPair(failureMediaId, failureFileIds, 'shared-shelf/_media/2023/04/failure.jpg');

  const resetSource = join(shelfRoot, 'reset');
  const resetFiles = { 'reset.jpg': 'reset main', 'reset.jpg.xmp': 'reset metadata' };
  await seedFiles(resetSource, resetFiles);
  const resetIndexReport = await scanGallery({ mode: 'index', reset: true });
  expect(resetIndexReport.movedItems).toBe(0);
  expect(resetIndexReport.indexedFiles).toBeGreaterThan(0);
  expect(await prisma.album.count()).toBe(0);
  for (const name of Object.keys(resetFiles)) {
    await indexedFile('shared-shelf/reset/' + name);
    expect((await lstat(join(resetSource, name))).isFile()).toBe(true);
  }

  const resetOrganizeReport = await scanGallery({ mode: 'index-and-organize', reset: true });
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
