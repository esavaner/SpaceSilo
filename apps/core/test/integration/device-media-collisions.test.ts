import { Logger } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { assert, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { expectJson, expectStatus, sha256 } from '../fixtures/core';
import { type DeviceMediaFixture, startDeviceMedia, uploadParts, type UploadInput } from '../fixtures/device-media';

let device: DeviceMediaFixture;

beforeAll(async () => {
  device = await startDeviceMedia();
}, 180_000);

function runReplacementProcess(phase: string, sessionId = '', version = '') {
  const script = join(import.meta.dirname, '../fixtures/device-media-replacement-process.mjs');
  const result = spawnSync(process.execPath, [script, phase, sessionId, version, device.userId], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(phase === 'restart' ? 0 : 86);
}

it('preserves unrelated files when a companion copy fails during replacement', async () => {
  const { prisma, tempDir, requestFinalize, commitUpload, expectCollision } = device;
  const asset = { filename: 'occupied.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
  const original = 'original image';
  const { mediaId } = await commitUpload({ ...asset, id: 'occupied', content: original });
  const media = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
  const path = join(tempDir, 'storage', media.path);
  const companion = { filename: 'occupied.mov', role: 'paired-video', content: 'new motion' };
  const occupied = join(dirname(path), companion.filename);
  await writeFile(occupied, 'unrelated video', { flag: 'wx' });
  const input = { ...asset, id: 'occupied-replace', content: 'new image', companion };
  const { sessionId, collision } = await expectCollision(input);

  const replacement = await requestFinalize(sessionId, { conflict: 'replace', collisionVersion: collision.version });
  expect(replacement.ok).toBe(false);
  expect(await readFile(path, 'utf8')).toBe(original);
  expect(await readFile(occupied, 'utf8')).toBe('unrelated video');
});

it('keeps a sidecar changed outside the Gallery after a collision', async () => {
  const { prisma, tempDir, requestFinalize, commitUpload, expectCollision } = device;
  const asset = { filename: 'edited.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
  const companion = { filename: 'edited.mov', role: 'paired-video', content: 'initial video' };
  const old = await commitUpload({ ...asset, id: 'edited-old', content: 'initial image', companion });
  const { sessionId, collision } = await expectCollision({ ...asset, id: 'edited-new', content: 'edited image' });
  const media = await prisma.media.findUniqueOrThrow({ where: { id: old.mediaId } });
  const path = join(tempDir, 'storage', media.path);
  const video = join(dirname(path), companion.filename);
  await writeFile(video, 'external edit');
  await expectStatus(409, requestFinalize(sessionId, { conflict: 'replace', collisionVersion: collision.version }));
  expect(await readFile(path, 'utf8')).toBe('initial image');
  expect(await readFile(video, 'utf8')).toBe('external edit');
  expect((await readdir(dirname(path))).some((name) => name.includes(sessionId))).toBe(false);
});

it.each(['copy', 'move', 'publish', 'commit'])(
  'recovers the whole replacement after process termination during %s',
  async (phase) => {
    const {
      prisma,
      tempDir,
      personalShelfId,
      deviceMediaUpload,
      createAlbum,
      stagingRoot,
      requestFinalize,
      finalizeUpload,
      commitUpload,
      expectCollision,
    } = device;
    const stem = `restart-${phase}`;
    const album = await createAlbum(stem);
    const asset = (version: string): UploadInput => ({
      id: `${stem}-${version}`,
      filename: stem + '.jpg',
      capturedAt: '2024-06-07T12:00:00.000Z',
      content: `${stem} ${version} image`,
      companion: { filename: stem + '.mov', role: 'paired-video', content: `${stem} ${version} video` },
    });
    const old = asset('old');
    const next = asset('new');
    const previous = await commitUpload({ ...old, albumId: album.id });
    const { sessionId, collision } = await expectCollision(next);
    const session = () => prisma.deviceMediaUploadSession.findUniqueOrThrow({ where: { id: sessionId } });
    const directory = join(tempDir, 'storage', personalShelfId, '_media', '2024', '06');
    const scratch = async () => (await readdir(directory)).filter((name) => name.includes(sessionId));
    const committed = phase === 'commit';
    runReplacementProcess(phase, sessionId, collision.version);
    expect((await session()).replacementOriginals).toHaveLength(2);
    expect((await scratch()).length).toBeGreaterThan(0);

    if (phase === 'publish') {
      // Another writer created a byte-identical companion. Restore the main file and keep the backup.
      const occupied = join(directory, next.companion!.filename);
      await writeFile(occupied, next.companion!.content, { flag: 'wx' });
      using log = vi.spyOn(Logger.prototype, 'error');
      await deviceMediaUpload.cleanupExpiredUploads(new Date('2100-01-01'));
      expect(log.mock.calls.some(([message]) => String(message).includes(sessionId))).toBe(true);
      expect(await readFile(occupied, 'utf8')).toBe(next.companion!.content);
      expect(await readFile(join(directory, old.filename), 'utf8')).toBe(old.content);
      expect((await session()).replacementStemKey).toBeTruthy();
      expect((await stat(stagingRoot(sessionId))).isDirectory()).toBe(true);
      await expectStatus(503, requestFinalize(sessionId, { conflict: 'skip' }));
      await rm(occupied);
    }

    runReplacementProcess('restart');
    expect(await scratch()).toEqual([]);
    expect(await session()).toMatchObject({
      status: committed ? 'committed' : 'collision',
      replacementStemKey: null,
      replacementOriginals: [],
      replacementTargets: [],
    });
    await deviceMediaUpload.cleanupExpiredUploads();
    const expected = committed ? next : old;
    const media = await prisma.media.findUniqueOrThrow({
      where: { id: committed ? (await session()).mediaId! : previous.mediaId },
      include: { files: true, albums: true },
    });
    expect(media.albums.map(({ id }) => id)).toEqual([album.id]);
    expect(media.hash).toBe(sha256(expected.content));
    expect(media.files).toHaveLength(2);
    for (const { filename, content } of uploadParts(expected)) {
      expect(await readFile(join(directory, filename), 'utf8')).toBe(content);
      expect(media.files.find((file) => file.originalName === filename)?.hash).toBe(sha256(content));
    }
    expect(await prisma.deviceMediaReceipt.findUnique({ where: { id: previous.receiptId } })).toMatchObject({
      state: committed ? 'purged' : 'active',
    });
    expect(await prisma.deviceMediaReceipt.findMany({ where: { assetId: next.id } })).toMatchObject(
      committed ? [{ state: 'active', mediaId: media.id }] : []
    );
    expect(fs.existsSync(stagingRoot(sessionId))).toBe(!committed);
    const retry = await finalizeUpload(sessionId, { conflict: 'replace', collisionVersion: collision.version });
    expect(retry).toMatchObject({ outcome: 'committed', ...(committed && { mediaId: media.id }) });
    expect(await prisma.deviceMediaReceipt.count({ where: { assetId: next.id } })).toBe(1);
  },
  60_000
);

it.each(['copy', 'publish'])('rolls back a disk-full error during replacement %s', async (phase) => {
  const { prisma, tempDir, requestFinalize, finalizeUpload, commitUpload, expectCollision } = device;
  const id = `disk-full-${phase}`;
  const asset = { filename: id + '.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
  const old = await commitUpload({ ...asset, id, content: id + ' old' });
  const input = { ...asset, id: id + '-new', content: id + ' new' };
  const { sessionId, collision } = await expectCollision(input);
  const replace = { conflict: 'replace' as const, collisionVersion: collision.version };
  const error = Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
  const link = fs.promises.link;
  const fault =
    phase === 'copy'
      ? vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (_, to) => {
          await writeFile(to, 'partial', { flag: 'wx' });
          throw error;
        })
      : vi.spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
          if (String(from).includes(`${sessionId}-new-`)) throw error;
          await link(from, to);
        });
  try {
    expect((await requestFinalize(sessionId, replace)).ok).toBe(false);
    expect(fault).toHaveBeenCalled();
  } finally {
    fault.mockRestore();
  }
  const stored = await prisma.media.findUniqueOrThrow({ where: { id: old.mediaId } });
  const path = join(tempDir, 'storage', stored.path);
  expect(await readFile(path, 'utf8')).toBe(id + ' old');
  expect((await readdir(dirname(path))).some((name) => name.includes(sessionId))).toBe(false);
  expect(await finalizeUpload(sessionId, replace)).toMatchObject({ outcome: 'committed' });
  expect(await readFile(path, 'utf8')).toBe(input.content);
});

it('bounds serialization retries, rolls back a replacement and resumes from acknowledged bytes', async () => {
  const { prisma, tempDir, userId, startUpload, requestFinalize, finalizeUpload, commitUpload, expectCollision } =
    device;
  const filename = 'contended.jpg';
  const capturedAt = '2024-06-07T12:00:00.000Z';
  const original = 'original before contention';
  const { mediaId } = await commitUpload({ id: 'before-contention', filename, capturedAt, content: original });
  const previous = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
  const path = join(tempDir, 'storage', previous.path);
  const input = { id: 'contended', filename, capturedAt, content: 'replacement after contention' };
  const { sessionId, collision } = await expectCollision(input);
  const replace = { conflict: 'replace', collisionVersion: collision.version };

  // Fail the last write after media and receipt changes. Sequence increments survive rollback.
  await prisma.$executeRaw`CREATE SEQUENCE commit_attempts`;
  await prisma.$executeRaw`
      CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('commit_attempts') <= 6 THEN
          RAISE serialization_failure;
        END IF;
        RETURN NEW;
      END $$`;
  await prisma.$executeRaw`
      CREATE TRIGGER fail_commit BEFORE UPDATE ON "DeviceMediaUploadSession"
      FOR EACH ROW WHEN (NEW."clientUploadId" = 'contended' AND NEW.status = 'committed')
      EXECUTE FUNCTION fail_commit()`;
  onTestFinished(async () => {
    await prisma.$executeRaw`DROP FUNCTION fail_commit() CASCADE`;
    await prisma.$executeRaw`DROP SEQUENCE commit_attempts`;
  });

  expect(await expectJson(503, requestFinalize(sessionId, replace))).toMatchObject({
    message: 'api.deviceMediaUploadBusy',
  });
  expect(await prisma.$queryRaw`SELECT last_value FROM commit_attempts`).toEqual([{ last_value: 5n }]);
  expect(await readFile(path, 'utf8')).toBe(original);
  expect(await prisma.deviceMediaReceipt.findFirst({ where: { userId, mediaId } })).toMatchObject({
    state: 'active',
  });
  expect(await prisma.media.count({ where: { hash: sha256(input.content) } })).toBe(0);
  expect(await startUpload(input)).toMatchObject({
    session: { id: sessionId, components: [{ bytesReceived: input.content.length }] },
  });

  const committed = await finalizeUpload(sessionId, replace);
  expect(committed).toMatchObject({ outcome: 'committed' });
  expect(await finalizeUpload(sessionId, replace)).toEqual(committed);
  expect(await readFile(path, 'utf8')).toBe(input.content);
  expect(await prisma.media.count({ where: { hash: sha256(input.content) } })).toBe(1);
  expect(await prisma.deviceMediaReceipt.count({ where: { userId, assetId: input.id } })).toBe(1);
});

it('applies filename collision choices to the whole logical asset and rejects stale Replace versions', async () => {
  const { prisma, personalShelfId, finalizeUpload, commitUpload, expectCollision } = device;
  const capturedAt = '2024-04-05T12:00:00.000Z';
  await commitUpload(
    {
      id: 'collision-original',
      filename: 'collision.jpg',
      content: 'collision old',
      companion: { filename: 'collision.mov', content: 'old motion', role: 'paired-video' },
      capturedAt,
    },
    6
  );

  const { collision, sessionId } = await expectCollision(
    {
      id: 'collision-new',
      filename: 'collision.jpg',
      content: 'collision new',
      companion: { filename: 'collision.mov', content: 'new motion', role: 'paired-video' },
      capturedAt,
    },
    7
  );
  expect(collision.suggestedName).toBe('collision (1).jpg');

  const current = await prisma.media.findUniqueOrThrow({
    where: { id: collision.mediaId },
  });
  await prisma.media.update({
    where: { id: current.id },
    data: { metadata: { changed: true } },
  });
  const stale = await finalizeUpload(sessionId, {
    conflict: 'replace',
    collisionVersion: collision.version,
  });
  expect(stale).toMatchObject({ outcome: 'collision' });

  const refreshed = await finalizeUpload(sessionId);
  expect(refreshed.outcome).toBe('collision');
  assert.isDefined(refreshed.collision);
  const replaced = await finalizeUpload(sessionId, {
    conflict: 'replace',
    collisionVersion: refreshed.collision.version,
  });
  expect(replaced).toMatchObject({ outcome: 'committed' });
  const replacement = await prisma.media.findFirstOrThrow({
    where: {
      shelfId: personalShelfId,
      files: { some: { hash: sha256('collision new') } },
    },
    include: { files: true },
  });
  expect(replacement.files.map((file) => file.hash).sort()).toEqual(
    [sha256('collision new'), sha256('new motion')].sort()
  );
});

it.each(['rename', 'skip'] as const)(
  'rechecks bytes and current matches only for a publishing collision choice (%s)',
  async (conflict) => {
    const { deviceMedia, stagingRoot, finalizeUpload, commitUpload, expectCollision } = device;
    const filename = `retry-${conflict}.jpg`;
    const capturedAt = '2024-06-07T12:00:00.000Z';
    const original = `original ${conflict}`;
    const changed = `changed ${conflict}`;
    await commitUpload({
      id: `retry-original-${conflict}`,
      filename,
      capturedAt,
      content: original,
    });

    using check = vi.spyOn(deviceMedia, 'check');
    using readStream = vi.spyOn(fs, 'createReadStream');
    syncBuiltinESMExports();
    onTestFinished(syncBuiltinESMExports);
    const staged = await expectCollision({ id: `retry-new-${conflict}`, filename, capturedAt, content: changed });
    const stagingReads = () =>
      readStream.mock.calls.filter(([file]) => String(file).startsWith(stagingRoot(staged.sessionId)));
    expect(stagingReads()).toHaveLength(1);
    check.mockClear();
    readStream.mockClear();
    const retried = await finalizeUpload(staged.sessionId, { conflict });
    expect(retried).toMatchObject({ outcome: conflict === 'rename' ? 'committed' : 'skipped' });
    expect(stagingReads()).toHaveLength(conflict === 'rename' ? 1 : 0);
    expect(check).toHaveBeenCalledTimes(conflict === 'rename' ? 1 : 0);
  }
);

it('rejects a same-size staging edit while awaiting a rename decision', async () => {
  const { prisma, stagingRoot, requestFinalize, commitUpload, expectCollision } = device;
  const input = { filename: 'rename-integrity.jpg', capturedAt: '2024-06-07T12:00:00.000Z' };
  await commitUpload({ ...input, id: 'rename-first', content: 'initial rename-integrity version' });
  const { sessionId } = await expectCollision({ ...input, id: 'rename-second', content: 'original' });
  const root = stagingRoot(sessionId);
  await writeFile(join(root, (await readdir(root))[0]), 'modified');
  await expectStatus(409, requestFinalize(sessionId, { conflict: 'rename' }));
  expect(await prisma.deviceMediaReceipt.count({ where: { assetId: 'rename-second' } })).toBe(0);
});

it('reserves trashed and numbered stems even when their files are missing on disk', async () => {
  const { prisma, tempDir, changePhoto, commitUpload } = device;
  const capturedAt = '2024-06-07T12:00:00.000Z';
  for (const stem of ['reserved', 'reserved (1)']) {
    const { mediaId } = await commitUpload({ id: stem, filename: stem + '.jpg', content: stem, capturedAt });
    await changePhoto(mediaId, 'trash');
    const row = await prisma.media.findUniqueOrThrow({ where: { id: mediaId } });
    await rm(join(tempDir, 'storage', row.path));
  }
  const { mediaId } = await commitUpload({
    id: 'next-reserved',
    filename: 'reserved.jpg',
    content: 'new reserved',
    capturedAt,
  });
  expect((await prisma.media.findUniqueOrThrow({ where: { id: mediaId } })).path).toMatch(/reserved \(2\)\.jpg$/);
});

it('rechecks the personal destination before committing a delayed rename', async () => {
  const { prisma, personalShelfId, requestFinalize, commitUpload, expectCollision } = device;
  const capturedAt = '2024-08-12T12:00:00.000Z';
  const filename = 'delayed-access.jpg';
  const input = { id: 'existing-access', filename, content: 'first version', capturedAt };
  await commitUpload(input);
  const changed = { ...input, id: 'lost-access', content: 'second version' };
  const { sessionId } = await expectCollision(changed);
  const where = { id: personalShelfId };
  await prisma.shelf.update({ where, data: { personal: false } });
  try {
    await expectStatus(403, requestFinalize(sessionId, { conflict: 'rename' }));
    expect(await prisma.media.count({ where: { hash: sha256(changed.content) } })).toBe(0);
  } finally {
    await prisma.shelf.update({ where, data: { personal: true } });
  }
});
