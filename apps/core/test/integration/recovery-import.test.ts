import { mkdir, readFile, readdir, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { RecoveryMapping } from '#build/common/recovery-access';
import { mediaFileVersion } from '#build/common/media-assets';
import { credentials, expectStatus, sha256 } from '../fixtures/core';
import { setupRecovery } from '../fixtures/recovery';
import { seedFiles } from '../fixtures/storage';

it('reconciles identities once and publishes an empty album collection before retrying release', async () => {
  const note = {
    id: 'preserved',
    title: 'Title',
    content: '**Markdown**',
    pinned: true,
    color: '#123456',
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-02-01'),
  };
  const { target, id, approve, point, state, removeSnapshot, content, source, request, destination } =
    await setupRecovery(async ({ prisma, tempDir, source, folder }, target) => {
      const setup = await target.db.shelf.findFirstOrThrow();
      const owner = await prisma.user.update({
        where: { email: 'owner@example.test' },
        data: { email: 'original@example.test' },
      });
      const personal = await prisma.shelf.findFirstOrThrow({ where: { ownerId: owner.id } });
      await prisma.user.createMany({
        data: [
          {
            id: 'disabled',
            email: 'disabled@example.test',
            name: 'Disabled',
            color: '#abcdef',
            password: 'unused',
            disabledAt: new Date(),
          },
          { id: 'removed', email: 'removed@example.test', password: 'unused', deletedAt: new Date() },
          { id: 'conflict', email: 'OWNER@example.test', name: 'Conflict', password: 'unused' },
        ],
      });
      await prisma.shelf.createMany({
        data: [
          { id: 'shared', name: 'Shared', ownerId: owner.id, color: '#654321' },
          { id: setup.id, name: 'Other', ownerId: 'conflict', personal: true },
          { id: 'empty', name: 'Empty', ownerId: source.adminId },
        ],
      });
      await prisma.shelfMember.createMany({
        data: [
          { shelfId: 'shared', userId: 'conflict', access: 'read' },
          { shelfId: 'shared', userId: 'disabled', access: 'edit' },
          { shelfId: 'shared', userId: source.adminId, access: 'admin' },
        ],
      });
      await prisma.note.createMany({
        data: [
          { ...note, ownerId: 'removed', shelfId: 'shared' },
          { ownerId: owner.id, shelfId: personal.id, content: 'owner' },
          { ownerId: owner.id, shelfId: personal.id, content: 'trash', deletedAt: new Date() },
        ],
      });
      await seedFiles(join(tempDir, 'files'), {
        [personal.id + '/home.txt']: 'owner',
        [setup.id + '/home.txt']: 'other',
      });
      await mkdir(join(folder, 'empty'));
      await utimes(join(folder, 'large.bin'), note.createdAt, note.updatedAt);
    });
  const { db } = target;
  const setup = await db.user.findFirstOrThrow();
  const personal = await db.shelf.findFirstOrThrow();
  const settings = await db.instanceSettings.findFirstOrThrow();
  await request(id + '/import', {}, 403, destination.token);
  await target.post(id + '/import', {}, 409);
  await target.post(id + '/start', await approve());
  expect((await target.wait('staged')).review).toEqual({
    originalOwner: 'original@example.test',
    setupOwner: setup.email,
    admins: ['admin@example.test'],
    conflicts: ['OWNER@example.test'],
    disabled: 1,
    removedAuthors: 1,
    grants: 3,
  });
  const reads = state.recoveryReads;
  // Interrupt after the exclusive move, before its version can be saved.
  await db.$executeRaw`ALTER TABLE "RecoveryPart" ADD CONSTRAINT interrupt CHECK ("path" <> 'photos/personal-admin/example.jpg' OR "publishedVersion" IS NULL)`;
  await target.post(id + '/import');
  const failed = await target.wait('api.backup.importFailed');
  expect(failed.failedPath).toBe('photos/personal-admin/example.jpg');
  expect(await db.note.count()).toBe(3);
  const photo = join(target.gallery, 'personal-admin/example.jpg');
  const large = join(target.files, 'personal-admin/folder/large.bin');
  expect(sha256(await readFile(large))).toBe(sha256(content));
  expect((await stat(large)).mtime).toEqual(note.updatedAt);
  const before = await stat(photo, { bigint: true });
  const mapping = (await db.recoveryJob.findFirstOrThrow()).mapping as unknown as RecoveryMapping;
  await db.$executeRaw`ALTER TABLE "RecoveryPart" DROP CONSTRAINT interrupt`;
  await target.restart();
  await expectStatus(409, target.get('/shelves'));
  await target.post(id + '/import', {}, 409);
  state.offline = true;
  await target.post(id + '/retry');
  await target.post(id + '/retry', {}, 409);
  const saved = await target.wait('api.backup.peer');
  expect(saved.phase).toBe('releasing');
  expect(saved.imported).toBe(point.stats.totalCount);
  expect(saved.gallery).toMatchObject({ processed: 2, items: 1 });
  expect(await db.media.findFirst({ include: { files: true } })).toMatchObject({
    path: 'personal-admin/example.jpg',
    files: expect.arrayContaining([
      expect.objectContaining({ path: 'personal-admin/example.jpg.xmp', role: 'sidecar:xmp' }),
    ]),
  });
  expect((await stat(photo, { bigint: true })).ino).toBe(before.ino);
  expect(state.recoveryReads).toBe(reads);
  await target.restart();
  expect((await target.status()).job?.phase).toBe('releasing');
  await target.post(id + '/cancel', {}, 409);
  for (const route of ['/users', '/shelves', '/notes', '/gallery/album']) await expectStatus(200, target.get(route));
  state.offline = false;
  await removeSnapshot(point.snapshot, 409);
  await expectStatus(401, target.login(credentials('admin')));
  await expectStatus(200, target.login(credentials('owner')));
  expect(await db.instanceSettings.findFirstOrThrow()).toEqual(settings);
  expect(await db.user.findMany({ where: { role: 'owner' } })).toEqual([{ ...setup, syncReviewId: id }]);
  expect(await db.user.count()).toBe(5);
  expect(await db.shelf.count()).toBe(5);
  expect((await db.recoveryJob.findFirstOrThrow()).mapping).toEqual(mapping);
  const users = new Map(mapping.users);
  const admin = users.get(source.adminId)!;
  const byId = (id: string) => db.user.findUniqueOrThrow({ where: { id } });
  expect(await byId(admin)).toMatchObject({
    email: 'admin@example.test',
    role: 'user',
    password: '',
    disabledAt: null,
  });
  expect(await byId(users.get('disabled')!)).toMatchObject({
    name: 'Disabled',
    color: '#abcdef',
    disabledAt: expect.any(Date),
  });
  expect(await byId(users.get('conflict')!)).toMatchObject({
    name: 'Conflict',
    email: expect.stringMatching(/@conflict\.invalid$/),
    disabledAt: expect.any(Date),
  });
  expect(await byId(users.get('removed')!)).toMatchObject({
    deletedAt: expect.any(Date),
    disabledAt: expect.any(Date),
  });
  const shared = await db.shelf.findUniqueOrThrow({ where: { id: 'shared' }, include: { members: true } });
  expect(shared).toMatchObject({ name: 'Shared', color: '#654321', ownerId: setup.id });
  expect(Object.fromEntries(shared.members.map((m) => [m.userId, m.access]))).toEqual({
    [admin]: 'admin',
    [users.get('disabled')!]: 'edit',
    [users.get('conflict')!]: 'read',
  });
  expect(await db.shelf.findMany({ where: { ownerId: setup.id, personal: true } })).toEqual([personal]);
  const other = new Map(mapping.shelves).get(personal.id)!;
  expect(other).not.toBe(personal.id);
  expect(await readFile(join(target.files, personal.id, 'home.txt'), 'utf8')).toBe('owner');
  expect(await readFile(join(target.files, other, 'home.txt'), 'utf8')).toBe('other');
  expect(await readdir(join(target.files, 'personal-admin/folder/empty'))).toEqual([]);
  expect(await readdir(join(target.gallery, 'empty'))).toEqual([]);
  expect(await readFile(photo, 'utf8')).toBe('original photo');
  expect(await readFile(photo + '.xmp', 'utf8')).toBe('sidecar');
  expect(
    (await db.recoveryPart.findFirstOrThrow({ where: { path: 'photos/personal-admin/example.jpg' } })).publishedVersion
  ).toBe(mediaFileVersion(await stat(photo, { bigint: true })));
  expect(await db.note.count()).toBe(3);
  expect(await db.note.findUniqueOrThrow({ where: { id: note.id } })).toEqual({
    ...note,
    ownerId: users.get('removed'),
    shelfId: 'shared',
    deletedAt: null,
  });
  expect(await db.note.findFirst({ where: { content: 'owner' } })).toMatchObject({
    ownerId: setup.id,
    shelfId: personal.id,
  });
  expect(await db.session.count({ where: { userId: { not: setup.id } } })).toBe(0);
  expect(await db.backup.count()).toBe(0);
  // A lost release acknowledgement cannot put a published library back under the lock.
  state.tamper = true;
  await target.post(id + '/retry');
  expect((await target.wait('api.backup.peer')).phase).toBe('releasing');
  state.tamper = false;
  await expectStatus(200, target.get('/gallery/album'));
  await removeSnapshot(point.snapshot, 200, { confirmLastComplete: true });
  await target.post(id + '/retry');
  await target.wait('complete');
  expect(await db.recoveryJob.findFirstOrThrow()).toMatchObject({ sealedKey: '', peerKey: null });
  expect(await db.album.count()).toBe(0);
  expect(await db.note.count()).toBe(3);
  expect(state.recoveryReads).toBe(reads);
  for (const root of [target.files, target.gallery]) expect(await readdir(root)).not.toContain('_recovery-' + id);
}, 60000);
