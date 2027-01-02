import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi, type TestContext } from 'vitest';
import { previewForThumbnail } from '#build/common/media-assets';
import { recoveryPair } from '../test/fixtures/backup-pair';
import { signInAt } from '../test/fixtures/browser';
import { credentials, createMember, expectJson, expectStatus, httpRequest, sha256 } from '../test/fixtures/core';
import { replacement, seedLibrary } from '../test/fixtures/recovery';
import { seedFiles } from '../test/fixtures/storage';

const setup = { email: 'new@example.test', password: 'Replacement-only1', name: 'New owner', serverName: 'Rebuilt' };
const archive = { email: 'archive@example.test', password: 'Archive-only1' };
const task = '- [ ] Check the archive';
const grantsQuery = {
  select: { shelfId: true, access: true, user: { select: { email: true } } },
  orderBy: { access: 'asc' },
} as const;
type Target = Awaited<ReturnType<typeof replacement>>;
type Saved = Awaited<ReturnType<typeof loseSource>>;

async function checksums(root: string) {
  const sums: Record<string, string> = {};
  for (const file of await readdir(root, { recursive: true })) {
    const path = join(root, file);
    sums[file] = (await stat(path)).isFile() ? sha256(await readFile(path)) : 'directory';
  }
  return sums;
}

async function loseSource(ctx: TestContext) {
  const pair = await recoveryPair();
  const { destination, prisma, source, tempDir, directory, large, remote } = pair;
  await expectStatus(
    200,
    httpRequest(destination.base + '/api/users/' + destination.adminId, {
      token: destination.owner,
      method: 'PATCH',
      body: archive,
    })
  );
  const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  const { capturedAt } = await seedLibrary(pair, jpeg);
  const page = await signInAt(ctx, source.base, 'owner');
  await pair.approve({ daily: 1 });
  const first = (await pair.run()).lastPublication!;
  const owner = await prisma.user.findFirstOrThrow({ where: { role: 'owner' } });
  const reader = await createMember(pair.apiUrl, source.owner, 'member');
  await prisma.shelfMember.createMany({
    data: [
      { shelfId: 'shared', userId: reader.user.id, access: 'read' },
      { shelfId: 'shared', userId: owner.id, access: 'admin' },
    ],
  });
  await prisma.note.create({ data: { shelfId: 'shared', ownerId: owner.id, title: 'Recovery list', content: task } });
  await seedFiles(join(tempDir, 'files'), { 'shared/report.txt': 'before loss' });
  const grants = await prisma.shelfMember.findMany(grantsQuery);
  const files = await checksums(pair.folder);
  const hashes = { photo: sha256(jpeg), sidecar: sha256('sidecar'), report: sha256('before loss') };
  const full = (await pair.run()).lastPublication!;
  await pair.approve({ copyNotes: false });
  await writeFile(join(tempDir, 'files/shared/report.txt'), 'later version');
  const partial = (await pair.run()).lastPublication!;
  const shared = await stat(large(full), { bigint: true });
  expect(shared.nlink).toBe(3n);
  for (const date of [first, partial]) expect((await stat(large(date), { bigint: true })).ino).toBe(shared.ino);
  const history = await checksums(directory);
  await page.context().close();
  await pair.destroy();
  await expect(stat(tempDir)).rejects.toMatchObject({ code: 'ENOENT' });
  await destination.send(remote, undefined, 'DELETE');
  return { destination, directory, history, full, capturedAt, hashes, grants, files };
}

async function transfer(ctx: TestContext, target: Target, { destination, full }: Saved) {
  const base = new URL(target.api).origin;
  // Allow this web origin on the archive. Core independently trusts the fixture's test CA.
  await destination.restart(base);
  const page = await signInAt(ctx, base, setup, { ignoreHTTPSErrors: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/connections');
  await button('Add a connection').click();
  await page.getByLabel('Server address', { exact: true }).fill(destination.url);
  await page.getByLabel('Email', { exact: true }).fill(archive.email);
  await page.getByLabel('Password', { exact: true }).fill(archive.password);
  await button('Connect').click();
  await button('Add a connection').waitFor();
  await page.goto('/backups');
  await page.getByText('Retained', { exact: true }).waitFor();
  await button('Library recovery').click();
  await page.getByText(/Only some library data was backed up/).waitFor();
  await page.getByRole('combobox', { name: /^Snapshot/ }).click();
  const dates = page.getByRole('option', { name: /^Captured/ });
  await dates.first().waitFor();
  expect(await dates.count()).toBe(2);
  await dates.first().click();
  await button('Review users and shelves').click();
  await page.getByText(/^Shelves .*Family/).waitFor();
  const { state } = destination;
  state.dropRecoveryAt = 4;
  await button('Approve on both servers and transfer').click();
  await page.getByText(/Check the connection to the backup server/).waitFor();
  const paused = await target.wait('api.backup.peer');
  expect(paused.snapshot).toBe(full);
  expect(paused.bytes).toBeGreaterThan(0);
  const resume = Promise.withResolvers<void>();
  state.holdRecovery = resume.promise;
  try {
    await button('Retry').click();
    await ctx.expect.poll(() => state.recoveryReads).toBe(5);
    await page.context().close();
  } finally {
    resume.resolve();
  }
  const staged = await target.wait('staged');
  expect(staged.bytes).toBeGreaterThan(paused.bytes);
  await expectStatus(409, target.get('/notes'));
}

async function importAndRestart(ctx: TestContext, target: Target) {
  const review = await signInAt(ctx, new URL(target.api).origin, setup);
  await review.goto('/backups');
  await review.getByRole('button', { name: 'Library recovery' }).click();
  await review.getByText(/Map owner owner@example.test to new@example.test/).waitFor();
  await review.getByText(/Disabled accounts stay disabled \(1\)/).waitFor();
  await review.getByText(/former server admins .*admin@example.test/).waitFor();
  await review.getByText(/Device history is excluded/).waitFor();
  await review.getByText(/Trash.*public links/).waitFor();

  // Hold the checkpoint after the rename. Terminate Core with the file in place
  // and the old database version, then let startup reconcile the two.
  await target.db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT key FROM "RecoveryPart" WHERE path='photos/shared/example.jpg' FOR UPDATE`;
      await review.getByRole('button', { name: 'Confirm and import library' }).click();
      await vi.waitFor(() => stat(join(target.gallery, 'shared/example.jpg')), { timeout: 10000 });
      expect((await target.status()).job?.phase).toBe('importing');
      await review.context().close();
      await target.restart('crash');
    },
    { timeout: 30000 }
  );
  return target.wait('complete');
}

async function verifyAccess(target: Target, { grants, hashes, files }: Saved) {
  const { db } = target;
  expect(await db.user.count()).toBe(5);
  expect(await db.shelf.count()).toBe(5);
  expect(await db.backup.count()).toBe(0);
  const admin = await db.user.findUniqueOrThrow({ where: { email: credentials('admin').email } });
  expect(admin).toMatchObject({ role: 'user', password: '' });
  expect(await db.user.findUniqueOrThrow({ where: { email: 'disabled@example.test' } })).toMatchObject({
    disabledAt: expect.any(Date),
    password: '',
  });
  expect(await db.shelf.findUniqueOrThrow({ where: { id: 'shared' } })).toMatchObject({ ownerId: admin.id });
  expect(await db.shelfMember.findMany(grantsQuery)).toEqual(
    grants.map((grant) =>
      grant.user.email === credentials('owner').email ? { ...grant, user: { email: setup.email } } : grant
    )
  );
  await expectStatus(401, target.login(credentials('admin')));
  await expectStatus(401, target.login(credentials('member')));
  const member = await db.user.findUniqueOrThrow({ where: { email: credentials('member').email } });
  const password = 'Changed-password1';
  await target.resetPassword(member.id, password);
  const { accessToken: token } = await expectJson(200, target.login({ email: member.email, password }));
  const report = await expectStatus(200, target.get('/files/download?shelfId=shared&fileUri=report.txt', token));
  expect(sha256(await report.bytes())).toBe(hashes.report);
  await expectStatus(401, target.get('/files/download?shelfId=personal-admin&fileUri=folder/large.bin', token));
  await expectStatus(
    403,
    httpRequest(target.api + '/files/folder', {
      token,
      method: 'POST',
      body: { shelfId: 'shared', newPath: '', name: 'denied' },
    })
  );
  expect(await checksums(join(target.files, 'personal-admin/folder'))).toEqual(files);
  expect((await stat(join(target.files, 'personal-admin/folder/large.bin'))).nlink).toBe(1);
  return admin.id;
}

async function verifyGallery(target: Target, { capturedAt, hashes }: Saved, ownerId: string) {
  const { db } = target;
  await vi.waitFor(
    async () => {
      expect((await target.status()).job?.derivatives).toEqual({ ready: 2, pending: 0, failed: 0 });
    },
    { timeout: 20000 }
  );
  const photos = await db.media.findMany({ include: { files: true }, orderBy: { shelfId: 'asc' } });
  expect(photos.map((p) => p.shelfId)).toEqual(['personal-admin', 'shared']);
  for (const photo of photos) {
    const path = photo.shelfId + '/example.jpg';
    expect(photo).toMatchObject({
      path,
      ownerId,
      capturedAt,
      metadata: { captureDateEdited: true },
      hash: hashes.photo,
    });
    expect(photo.files).toHaveLength(2);
    expect(photo.files).toContainEqual(
      expect.objectContaining({ role: 'sidecar', path: path + '.xmp', hash: hashes.sidecar })
    );
    expect(sha256(await readFile(join(target.gallery, path)))).toBe(hashes.photo);
    expect(sha256(await readFile(join(target.gallery, path + '.xmp')))).toBe(hashes.sidecar);
    for (const file of [photo.thumbnailPath!, previewForThumbnail(photo.thumbnailPath!)]) {
      expect(await sharp(join(target.appdata, file)).metadata()).toMatchObject({ format: 'jpeg' });
    }
  }
  expect((await readdir(join(target.gallery, 'shared'))).sort()).toEqual(['example.jpg', 'example.jpg.xmp']);
  const family = { shelfId: 'shared', ownerId };
  expect(
    await db.album.findMany({ include: { media: { select: { id: true } } }, orderBy: { id: 'asc' } })
  ).toMatchObject([
    { ...family, id: 'child', parentId: 'root', capturedAt, media: [{ id: photos[1].id }] },
    { ...family, id: 'empty-album', parentId: 'child', media: [] },
    { ...family, id: 'root', parentId: null, media: [] },
  ]);
}

it('recovers a retained complete date in the app after the source is destroyed', async (ctx) => {
  const saved = await loseSource(ctx);
  const { destination, directory, history } = saved;
  const target = await replacement(destination.tempDir, setup);
  const { db } = target;
  const owner = await db.user.findFirstOrThrow();
  const settings = await db.instanceSettings.findFirstOrThrow();
  await transfer(ctx, target, saved);
  const reads = destination.state.recoveryReads;
  const job = await importAndRestart(ctx, target);
  expect(job.gallery).toMatchObject({ items: 2, albums: 3, albumMembers: 1 });
  expect(destination.state.recoveryReads).toBe(reads);
  expect(await checksums(directory)).toEqual(history);

  await destination.stop();
  const offline = directory + '-offline';
  await rename(directory, offline);
  await target.restart();
  expect(await db.instanceSettings.findFirstOrThrow()).toEqual(settings);
  expect(await db.user.findMany({ where: { role: 'owner' } })).toEqual([{ ...owner, syncReviewId: job.id }]);
  const adminId = await verifyAccess(target, saved);
  await verifyGallery(target, saved, adminId);
  expect(await db.note.findMany({ orderBy: { content: 'asc' } })).toMatchObject([
    { ownerId: owner.id, content: task, shelfId: 'shared' },
    { content: 'kept', shelfId: 'shared' },
    { ownerId: adminId, content: 'original note', shelfId: 'personal-admin' },
  ]);
  const restored = await signInAt(ctx, new URL(target.api).origin, setup);
  await restored.goto('/notes');
  await restored.getByRole('button', { name: /^Recovery list/ }).click();
  await restored.getByRole('checkbox', { name: 'Task: Check the archive' }).check();
  await ctx.expect
    .poll(async () => (await db.note.findFirst({ where: { title: 'Recovery list' } }))?.content)
    .toBe(task.replace('[ ]', '[x]'));
  expect(await checksums(offline)).toEqual(history);
}, 120_000);
