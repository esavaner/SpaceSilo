import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { mediaFileVersion } from '#build/common/media-assets';
import type { RecoveryMapping } from '#build/common/recovery-access';
import { credentials, expectJson, expectStatus, sha256 } from '../fixtures/core';
import { setupRecovery } from '../fixtures/recovery';
import { seedFiles } from '../fixtures/storage';

it('resumes a private Gallery batch, rechecks changed originals and keeps album references shelf-specific', async () => {
  const jpeg = await sharp({ create: { width: 24, height: 12, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  const capturedAt = new Date('2002-03-04T06:00:00Z');
  const createdAt = new Date('2022-01-01');
  let personal = '';
  const { target, id, approve, source, state, removeSnapshot, point } = await setupRecovery(
    async ({ prisma, tempDir, photo, source }) => {
      const owner = await prisma.user.findFirstOrThrow({ where: { role: 'owner' } });
      personal = (await prisma.shelf.findFirstOrThrow({ where: { personal: true, ownerId: owner.id } })).id;
      const root = join(tempDir, 'storage');
      await writeFile(photo, jpeg);
      await seedFiles(root, {
        [personal + '/trip/shot.jpg']: jpeg,
        [personal + '/trip/shot.dng']: 'raw',
        [personal + '/trip/shot.mov']: 'paired',
        [personal + '/trip/shot.jpg.xmp']: 'metadata',
        [personal + '/trip/other.jpg']: jpeg,
        [personal + '/trip/deleted.jpg']: 'gone',
        [personal + '/trip/orphan.xmp']: 'missing main',
        [personal + '/trip/file.txt']: 'unsupported',
        [personal + '/trip/video.mp4']: 'invalid video',
        ...Object.fromEntries(Array.from({ length: 128 }, (_, i) => [personal + '/trip/shot.ext' + i, 'extra-' + i])),
      });
      for (const [mediaId, shelfId, name, bytes] of [
        ['admin-shot', 'personal-admin', 'example.jpg', jpeg],
        ['owner-shot', personal, 'trip/shot.jpg', jpeg],
        ['deleted', personal, 'trip/deleted.jpg', Buffer.from('gone')],
      ] as const) {
        const path = shelfId + '/' + name;
        const hash = sha256(bytes);
        await prisma.media.create({
          data: {
            id: mediaId,
            ownerId: source.adminId,
            shelfId,
            hash,
            path,
            stemKey: name,
            capturedAt,
            createdAt,
            metadata: { captureDateEdited: true },
            deletedAt: mediaId === 'deleted' ? new Date() : null,
            files: {
              create: [
                { path, hash, size: bytes.length, role: 'main', originalName: 'original.jpg', displayable: true },
                ...(mediaId === 'owner-shot'
                  ? [
                      {
                        path: personal + '/trip/shot.dng',
                        hash: sha256('raw'),
                        size: 3,
                        role: 'sidecar:dng',
                        originalName: 'original.dng',
                        displayable: true,
                      },
                    ]
                  : []),
              ],
            },
          },
        });
      }
      const family = { shelfId: personal, ownerId: owner.id, createdAt, updatedAt: capturedAt };
      await prisma.album.create({ data: { ...family, id: 'root', name: 'Family', capturedAt } });
      await prisma.album.create({
        data: {
          ...family,
          id: 'child',
          name: 'Trip',
          parentId: 'root',
          capturedAt,
          media: { connect: [{ id: 'owner-shot' }, { id: 'deleted' }] },
        },
      });
      await prisma.album.create({ data: { ...family, id: 'empty', name: 'Empty', parentId: 'child' } });
      await prisma.album.create({ data: { ...family, id: 'trash', name: 'Trash', deletedAt: new Date() } });
      await prisma.album.create({
        data: {
          id: 'admin',
          name: 'Trip',
          shelfId: 'personal-admin',
          ownerId: source.adminId,
          media: { connect: { id: 'admin-shot' } },
        },
      });
    }
  );
  const { db } = target;
  await target.post(id + '/start', await approve());
  await target.wait('staged');
  const reads = state.recoveryReads;
  await db.$executeRaw`ALTER TABLE "RecoveryJob" ADD CONSTRAINT stop_index CHECK (("gallery"->>'processed')::int <= 128)`;
  await target.post(id + '/import');
  const failed = await target.wait('api.backup.indexFailed');
  expect(failed.phase).toBe('indexing');
  expect(failed.gallery?.processed).toBe(128);
  const saved = await db.media.findMany({ select: { id: true } });
  expect(saved.length).toBeGreaterThan(0);
  await target.write();
  await expectStatus(409, target.get('/gallery'));
  const mapping = (await db.recoveryJob.findFirstOrThrow()).mapping as unknown as RecoveryMapping;
  const shelfId = new Map(mapping.shelves).get(personal)!;
  const admin = new Map(mapping.users).get(source.adminId)!;
  const path = join(target.gallery, shelfId, 'trip/shot.jpg');
  await vi.waitFor(async () => expect((await target.status()).job?.derivatives?.pending).toBe(0), { timeout: 5000 });
  const original = await stat(path);
  const changed = Buffer.from(jpeg);
  changed[32] ^= 1;
  await writeFile(path, changed, { flag: 'r+' });
  await db.$executeRaw`ALTER TABLE "RecoveryJob" DROP CONSTRAINT stop_index`;
  // Recreate the persisted running state seen after an abrupt stop between batches.
  await db.recoveryJob.update({ where: { id }, data: { error: null, failedPath: null } });
  await target.restart();
  expect((await target.wait('api.file.verificationFailed')).failedPath).toBe('photos/' + personal + '/trip/shot.jpg');
  await writeFile(path, jpeg, { flag: 'r+' });
  expect((await stat(path)).ino).toBe(original.ino);
  await target.post(id + '/retry');
  const job = await target.wait('complete');
  expect(job.gallery).toMatchObject({ processed: 138, items: 3, duplicates: 1, unsupported: 1, orphaned: 1 });
  expect(await db.media.findMany({ select: { id: true } })).toEqual(expect.arrayContaining(saved));
  expect(await db.media.count()).toBe(3);
  const main = await db.recoveryPart.findUniqueOrThrow({
    where: { jobId_sourceMediaId: { jobId: id, sourceMediaId: 'owner-shot' } },
  });
  expect(main).toMatchObject({ path: 'photos/' + personal + '/trip/shot.jpg', sha256: sha256(jpeg) });
  const other = await db.recoveryPart.findFirstOrThrow({ where: { sourceMediaId: 'admin-shot' } });
  expect(other.mediaId).not.toBe(main.mediaId);
  expect(job.gallery).toMatchObject({ albums: 4, albumMembers: 2 });
  await target.restart();
  const ownerId = mapping.ownerId;
  const family = { shelfId, ownerId, createdAt, updatedAt: capturedAt, deletedAt: null };
  expect(await db.album.findMany({ include: { media: { select: { id: true } } }, orderBy: { id: 'asc' } })).toEqual([
    expect.objectContaining({ id: 'admin', shelfId: 'personal-admin', ownerId: admin, media: [{ id: other.mediaId }] }),
    { ...family, id: 'child', name: 'Trip', parentId: 'root', capturedAt, media: [{ id: main.mediaId }] },
    { ...family, id: 'empty', name: 'Empty', parentId: 'child', capturedAt: null, media: [] },
    { ...family, id: 'root', name: 'Family', parentId: null, capturedAt, media: [] },
  ]);
  await target.resetPassword(admin, credentials('admin').password);
  const { accessToken } = await expectJson(200, target.login(credentials('admin')));
  expect(await expectJson(200, target.get('/gallery/album', accessToken))).toMatchObject([
    { id: 'admin', photoCount: 1, subalbumCount: 0 },
  ]);
  await expectStatus(401, target.get('/gallery/album?parentId=root', accessToken));
  expect(await db.media.findUnique({ where: { id: other.mediaId! } })).toMatchObject({
    shelfId: 'personal-admin',
    hash: main.sha256,
  });
  const item = await db.media.findUniqueOrThrow({ where: { id: main.mediaId! }, include: { files: true } });
  expect(item).toMatchObject({
    shelfId,
    ownerId: admin,
    createdAt,
    capturedAt,
    metadata: { captureDateEdited: true, mediaType: 'image' },
  });
  expect(item.files).toHaveLength(132);
  expect(item.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: 'main',
        originalName: 'original.jpg',
        fileVersion: mediaFileVersion(await stat(path, { bigint: true })),
      }),
      expect.objectContaining({ role: 'paired-video' }),
      expect.objectContaining({ role: 'sidecar:dng', originalName: 'original.dng' }),
      expect.objectContaining({ role: 'sidecar:xmp' }),
    ])
  );
  expect(await db.media.findFirst({ where: { path: { endsWith: 'video.mp4' } } })).toMatchObject({
    metadata: { mediaType: 'video' },
  });
  expect(await readFile(join(target.gallery, shelfId, 'trip/file.txt'), 'utf8')).toBe('unsupported');
  await expect(stat(join(target.gallery, shelfId, 'trip/deleted.jpg'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await expectJson(200, target.login(credentials('owner')))).user.syncReviewId).toBe(id);
  await vi.waitFor(
    async () => expect((await target.status()).job?.derivatives).toEqual({ ready: 2, failed: 1, pending: 0 }),
    { timeout: 20000 }
  );
  expect(await db.mediaDerivative.count()).toBe(4);
  await target.post(id + '/retry');
  expect((await target.status()).job?.derivatives).toEqual({ ready: 2, failed: 0, pending: 1 });
  expect(state.recoveryReads).toBe(reads);
  await target.post(id + '/cancel', {}, 409);
  await expectStatus(200, target.get('/gallery'));
  await removeSnapshot(point.snapshot, 200, { confirmLastComplete: true });
}, 90000);
