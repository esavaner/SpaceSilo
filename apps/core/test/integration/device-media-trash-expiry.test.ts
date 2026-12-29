import fs from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { changePhotos, expectJson, httpRequest } from '../fixtures/core';
import { type DeviceMediaFixture, startDeviceMedia } from '../fixtures/device-media';
import { GalleryPurgeService } from '#build/services/gallery-purge.service';
import { mediaContentVersion } from '#build/common/media-assets';

let device: DeviceMediaFixture;
let purges: GalleryPurgeService;

beforeAll(async () => {
  device = await startDeviceMedia();
  purges = device.app.get(GalleryPurgeService);
}, 180_000);

const old = new Date(Date.now() - 10 * 86_400_000);
const retention = (trashRetentionDays: number | null) =>
  device.prisma.instanceSettings.update({ where: { id: 1 }, data: { trashRetentionDays } });

beforeEach(async ({ onTestFinished }) => {
  await retention(7);
  onTestFinished(async () => {
    await retention(null);
  });
});

async function trashed(name: string) {
  const { prisma, tempDir, userId, backedUpPhoto, changePhoto } = device;
  const { media, receipt } = await backedUpPhoto(name, 'expiry', name, name + ' companion');
  await changePhoto(media.id, 'trash');
  const target = await prisma.media.update({ where: { id: media.id }, data: { deletedAt: old } });
  const paths = media.files.sort((a, b) => a.id.localeCompare(b.id)).map((file) => join(tempDir, 'storage', file.path));
  const state = () => prisma.deviceMediaReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
  const markers = () => prisma.deviceMediaDeletionMarker.count({ where: { userId, manifestKey: receipt.manifestKey } });
  return { target, paths, state, markers, files: media.files };
}

it('applies one server period to personal and shared media, preserving receipts and deletion markers', async () => {
  const { prisma, tempDir, baseUrl, token, userId, personalShelfId, createMedia } = device;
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
  const { deviceMedia, changePhoto } = device;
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
  const { prisma, baseUrl, token, deviceMedia } = device;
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
  const { prisma, changePhoto } = device;
  const { target, files, paths, state } = await trashed('protected');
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
  const { deviceMedia } = device;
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
  const { prisma } = device;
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
  const { prisma, personalShelfId, changePhoto } = device;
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
  await changePhoto(target.id, 'restore');
  expect(await state()).toMatchObject({ state: 'active' });
});
