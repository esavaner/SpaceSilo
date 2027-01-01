import fs from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, onTestFinished, vi } from 'vitest';
import { hashFile, listFilesRecursive, mediaFileVersion } from '#build/common/media-assets';
import { indexRecovery } from '#build/common/recovery-gallery';
import { fileKey, identity, stagingDirectories } from '#build/common/recovery-transfer';
import { DeviceMediaDerivativesService } from '#build/services/device-media-derivatives.service';
import { MediaService } from '#build/services/media.service';
import { SettingsService } from '#build/services/settings.service';
import { setupOwner, sha256, startCore } from '../fixtures/core';

it('indexes 1,024 verified photos and builds thumbnails without rediscovering or rehashing originals', async () => {
  const { app, prisma, apiUrl, tempDir } = await startCore();
  const { user } = await setupOwner(apiUrl);
  const { id: shelf } = await prisma.shelf.findFirstOrThrow();
  const settings = app.get(SettingsService);
  await settings.updateSettings({ ...settings.getSettings(), previewsEnabled: false });
  const count = 1024;
  const job = await prisma.recoveryJob.create({
    data: {
      id: 'large',
      backupId: 'archive',
      snapshot: 'date',
      revision: 'complete',
      replacement: 'new',
      serverUrl: 'unused',
      publicKey: 'unused',
      sealedKey: 'unused',
      phase: 'indexing',
      point: { stats: { photos: { count } } },
      mapping: { ownerId: user.id, personalId: shelf, users: [], shelves: [['old', shelf]] },
    },
  });
  using scopes = new DisposableStack();
  const { notes } = await stagingDirectories(prisma, job.id, scopes, true);
  const metadata = join(notes, 'recovery.ndjson');
  await writeFile(metadata, '{"section":"media"}\n{"section":"components"}\n{"section":"albums"}\n');
  const info = await stat(metadata, { bigint: true });
  await prisma.recoveryPart.create({
    data: {
      jobId: job.id,
      key: 'recovery.ndjson',
      path: 'recovery.ndjson',
      identity: identity(info),
      version: mediaFileVersion(info),
    },
  });
  const root = join(tempDir, 'storage', shelf);
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  const dated = await sharp(jpeg)
    .withExif({ IFD2: { DateTimeOriginal: '2021:02:14 12:00:00' } })
    .jpeg()
    .toBuffer();
  for (let offset = 0; offset < count; offset += 64) {
    const data = await Promise.all(
      Array.from({ length: 64 }, async (_, i) => {
        const name = offset + i + '.jpg';
        const bytes = Buffer.concat([name === '0.jpg' ? dated : jpeg, Buffer.from(name)]);
        const path = 'photos/old/' + name;
        const location = join(root, name);
        await writeFile(location, bytes);
        const info = await stat(location, { bigint: true });
        return {
          jobId: job.id,
          key: fileKey(path),
          path,
          identity: identity(info),
          publishedVersion: mediaFileVersion(info),
          offset: info.size,
          sha256: sha256(bytes),
        };
      })
    );
    await prisma.recoveryPart.createMany({ data });
  }
  using reads = vi.spyOn(fs, 'createReadStream');
  using listings = vi.spyOn(fs.promises, 'readdir');
  using directories = vi.spyOn(fs.promises, 'opendir');
  syncBuiltinESMExports();
  onTestFinished(syncBuiltinESMExports);
  // Positive controls for the same filesystem calls used by ordinary scans.
  await hashFile(join(root, '0.jpg'));
  await listFilesRecursive(root);
  expect(reads).toHaveBeenCalledOnce();
  expect(listings).toHaveBeenCalledOnce();
  reads.mockClear();
  listings.mockClear();
  const worker = app.get(DeviceMediaDerivativesService);
  const wake = vi.fn(() => worker.wake());
  const progress = await indexRecovery(
    prisma,
    job,
    app.get(MediaService),
    new AbortController().signal,
    () => {},
    wake
  );
  expect(progress).toMatchObject({ processed: count, items: count });
  const first = await prisma.media.findFirstOrThrow({ where: { path: shelf + '/0.jpg' } });
  expect(first.capturedAt.getFullYear()).toBe(2021);
  expect(wake).toHaveBeenCalledTimes(8);
  await vi.waitFor(async () => expect(await prisma.mediaDerivative.count()).toBe(count), {
    timeout: 60000,
    interval: 250,
  });
  expect(await prisma.media.count({ where: { thumbnailPath: { not: null } } })).toBe(count);
  expect(listings).not.toHaveBeenCalled();
  expect(directories).not.toHaveBeenCalled();
  expect(reads).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/recovery\.ndjson$/), expect.any(Object));
}, 90000);
