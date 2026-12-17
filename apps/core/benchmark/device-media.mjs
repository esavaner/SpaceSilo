import { JwtService } from '@nestjs/jwt';
import { existsSync, openAsBlob, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { coreFixture, importBuilt } from '../test/core-fixture';
import { File as FileSource, mountDevice, readFixture } from './node-device.mjs';
import { startDeviceMediaBaseline } from '../../native/src/lib/device-media-baseline';
import * as library from '../../native/src/lib/device-media-library';
import {
  runDeviceMediaSync,
  runDeviceMediaUploadBatch,
  transferDeviceMediaItem,
} from '../../native/src/lib/device-media-sync-runner';
import { cacheVerifiedDeviceMediaItems } from '../../native/src/utils/device-media-status-cache';
import { createDefaultSyncProfile } from '../../native/src/utils/device-media-sync-state';
import { openSyncProgress } from '../../native/src/lib/device-media-sync-progress';

const startCore = coreFixture();
const now = () => performance.now();
const report = (stage, data) => process.stdout.write(stage + ' ' + JSON.stringify(data) + '\n');

async function createTarget(app, prisma) {
  const user = await prisma.user.create({
    data: { email: 'benchmark@example.test', password: 'unused', role: 'user', name: 'Benchmark' },
  });
  const group = await prisma.group.create({ data: { name: 'Personal', ownerId: user.id, personal: true } });
  const session = await prisma.session.create({
    data: { userId: user.id, tokenHash: 'unused', expiresAt: new Date(Date.now() + 30 * 60_000) },
  });
  const token = app
    .get(JwtService)
    .sign({ sub: user.id, email: user.email, role: user.role, sid: session.id, typ: 'access' });
  const url = (await app.getUrl()) + '/api/gallery/device-media';
  const target = { serverId: 'local', accountId: user.id, personalGroupId: group.id };

  async function post(route, dto) {
    const headers = { Authorization: 'Bearer ' + token };
    const json = !(dto instanceof FormData || dto instanceof Blob);
    if (json) headers['Content-Type'] = 'application/json';
    const response = await fetch(url + route, {
      method: 'POST',
      headers,
      body: json ? JSON.stringify(dto) : dto,
      redirect: 'error',
    });
    if (!response.ok)
      throw Object.assign(new Error('Local request failed with HTTP ' + response.status), { status: response.status });
    return response.json();
  }
  return { target, post };
}

function measure(object, method, totals, key, include = () => true) {
  const original = object[method].bind(object);
  vi.spyOn(object, method).mockImplementation(async (...args) => {
    if (!include(...args)) return original(...args);
    const start = now();
    try {
      return await original(...args);
    } finally {
      totals[key] += now() - start;
    }
  });
}

async function replay({ target, post }, manifests, totals, runId) {
  const counts = { check: 0, start: 0, chunk: 0, finalize: 0 };
  const started = now();
  const baseline = startDeviceMediaBaseline();
  let firstCheckMs = null;
  let peakBatch = 0;
  let lastTick = started;
  let maxLagMs = 0;
  const sample = () => {
    const time = now();
    maxLagMs = Math.max(maxLagMs, Math.round(time - lastTick) - 10);
    lastTick = time;
  };
  const timer = setInterval(sample, 10);
  let firstChunkMs = null;
  let firstCommitMs = null;
  let sentBytes = 0;
  async function request(stage, route, body) {
    counts[stage]++;
    const start = now();
    try {
      const result = await post(route, body);
      if (result.outcome === 'committed') firstCommitMs ??= Math.round(now() - started);
      return result;
    } catch (error) {
      error.stage = stage;
      throw error;
    } finally {
      totals[stage] += now() - start;
    }
  }
  const gallery = {
    checkDeviceMedia(dto) {
      firstCheckMs ??= Math.round(now() - started);
      manifests.push(dto);
      return request('check', '/check', dto);
    },
    startDeviceMediaUpload: (dto) => request('start', '/upload', dto),
    async uploadDeviceMediaChunk(session, component, offset, file, { direct }) {
      if (direct) {
        const body = await openAsBlob(file.path, { type: 'application/octet-stream' });
        firstChunkMs ??= Math.round(now() - started);
        sentBytes += body.size;
        return request('chunk', '/upload/' + session + '/components/' + component, body);
      }
      const bytes = readFileSync(file.path);
      const form = new FormData();
      form.append('offset', String(offset));
      form.append('chunk', new Blob([bytes]), 'chunk.bin');
      firstChunkMs ??= Math.round(now() - started);
      sentBytes += bytes.length;
      return request('chunk', '/upload/' + session + '/chunks/' + component, form);
    },
    finalizeDeviceMediaUpload: (session, dto) => request('finalize', '/upload/' + session + '/finalize', dto),
  };
  const shared = { client: { gallery }, installationId: 'benchmark', baseline };
  const profile = createDefaultSyncProfile(target);
  const progress = await openSyncProgress(profile, shared.installationId, runId);
  const result = await runDeviceMediaSync({
    ...shared,
    profile,
    progress,
    runId,
    shouldContinue: () => true,
    canContinue: async () => true,
    uploadBatch: (items, _scope, prepared, workers) => {
      peakBatch = Math.max(peakBatch, items.length);
      return runDeviceMediaUploadBatch(
        items,
        async (item) => {
          let transfer;
          try {
            transfer = await transferDeviceMediaItem({
              ...shared,
              runId,
              item,
              hashed: prepared.get(item.id),
              clientUploadId: item.platformAssetId,
            });
          } catch (error) {
            // Finish the batch just like the queue. Only confirmed transaction conflicts can enter recovery.
            if (error.stage === 'finalize' && error.status === 500) return { item, status: 'failed' };
            throw error;
          }
          if (transfer.outcome !== 'committed') throw new Error('Transfer did not commit');
          const { mediaId, receiptId } = transfer;
          await cacheVerifiedDeviceMediaItems([
            {
              ...target,
              installationId: shared.installationId,
              item: transfer.hashed.item,
              mediaId,
              receiptId,
              creationKey: transfer.creationKey,
            },
          ]);
          const outcome = {
            item,
            mediaId,
            receiptId,
            status: 'uploaded',
            result: transfer.deduplicated ? 'deduplicated' : 'uploaded',
          };
          await progress.record([outcome]);
          return outcome;
        },
        workers
      );
    },
  }).finally(() => {
    clearInterval(timer);
    sample();
  });
  const { inspected, bytesHashed, elapsedMs } = baseline.finish();
  expect(baseline.windows().reduce((sum, window) => sum + window.bytes, 0)).toBe(sentBytes);
  expect(result.completed).toBe(true);
  const { conflicts, ...durations } = totals;
  expect(result.summary.failed).toBe(conflicts);
  expect(result.summary.attention).toBe(conflicts);
  return {
    inspected,
    bytesHashed,
    sentBytes,
    firstCheckMs,
    peakBatch,
    maxLagMs,
    firstChunkMs,
    firstCommitMs,
    elapsedMs,
    counts,
    uploaded: result.summary.uploaded,
    deduplicated: result.summary.deduplicated,
    finalizeConflicts: conflicts,
    summedMs: Object.fromEntries(Object.entries(durations).map(([k, v]) => [k, Math.round(v)])),
  };
}

async function verify({ post }, prisma, tempDir, files, manifests) {
  const { hashFile, previewForThumbnail, resolveStoredDerivativePath, resolveStoredThumbnailPath } =
    await importBuilt('common/media-assets');
  const media = await prisma.media.findMany({
    select: {
      id: true,
      thumbnailPath: true,
      hash: true,
      files: { select: { path: true, hash: true, size: true } },
    },
  });
  const receipts = await prisma.deviceMediaReceipt.findMany({
    where: { state: 'active' },
    select: { id: true, assetId: true, mediaId: true },
  });
  expect(media.length).toBe(files.length);
  expect(receipts.length).toBe(files.length);
  const byId = new Map(media.map((row) => [row.id, row]));
  const byAsset = new Map(receipts.map((row) => [row.assetId, row]));
  expect(new Set(receipts.map((row) => row.mediaId)).size).toBe(files.length);
  let thumbnails = 0;
  let previews = 0;
  for (const { asset, size } of files) {
    const row = byId.get(byAsset.get(asset.id)?.mediaId);
    expect(row?.files.length).toBe(1);
    const original = row.files[0];
    expect(Number(original.size)).toBe(size);
    const sourceHash = await hashFile(new FileSource(asset.uri).path).catch(() => {
      throw new Error('Cannot re-read a fixture original for verification.');
    });
    const storedHash = await hashFile(join(tempDir, 'storage', original.path));
    expect(sourceHash === storedHash && row.hash === sourceHash && original.hash === sourceHash).toBe(true);
    expect(row.thumbnailPath && existsSync(resolveStoredThumbnailPath(row.thumbnailPath))).toBe(true);
    thumbnails++;
    if (existsSync(resolveStoredDerivativePath(previewForThumbnail(row.thumbnailPath), 'previews'))) previews++;
  }
  const start = now();
  const matches = new Set();
  for (const dto of manifests) {
    const { results } = await post('/check', dto);
    expect(results.length).toBe(dto.assets.length);
    for (const result of results) {
      const receipt = byAsset.get(result.assetId);
      expect(
        result.status === 'on-server' &&
          !!result.creationKey &&
          result.verifiedComponents === 1 &&
          result.requiredComponents === 1 &&
          receipt?.mediaId &&
          receipt.mediaId === result.mediaId &&
          receipt.id === result.receiptId
      ).toBe(true);
      matches.add(result.assetId);
    }
  }
  expect(matches.size).toBe(files.length);
  return { verified: matches.size, thumbnails, previews, serverRecheckMs: Math.round(now() - start) };
}

it('backs up local originals and repeats unchanged', async () => {
  const files = readFixture();
  const videos = files.filter(({ asset }) => asset.mediaType === 'video').length;
  const bytes = files.reduce((total, file) => total + file.size, 0);
  report('Fixture', { photos: files.length - videos, videos, bytes });
  const { app, prisma, tempDir } = await startCore({ http: true });
  mountDevice(
    tempDir,
    files.map((file) => file.asset)
  );
  const client = await createTarget(app, prisma);
  const { MediaService } = await importBuilt('services/media.service');
  const totals = {
    hash: 0,
    check: 0,
    start: 0,
    chunk: 0,
    finalize: 0,
    serverFinalize: 0,
    prepareManifest: 0,
    conflicts: 0,
  };
  const { DeviceMediaUploadService } = await importBuilt('services/device-media-upload.service');
  const service = app.get(DeviceMediaUploadService);
  const finalize = service.finalize.bind(service);
  const finalizeMs = [];
  const { DeviceMediaDerivativesService } = await importBuilt('services/device-media-derivatives.service');
  const worker = app.get(DeviceMediaDerivativesService);
  const processJob = worker.process.bind(worker);
  const readyAt = new Map();
  worker.process = async (job) => {
    const published = await processJob(job);
    if (published) readyAt.set(job.id, Date.now());
    return published;
  };
  service.finalize = async (...args) => {
    const start = now();
    try {
      return await finalize(...args);
    } catch (e) {
      if (e.code === 'P2034') totals.conflicts++;
      throw e;
    } finally {
      const duration = now() - start;
      finalizeMs.push(duration);
      totals.serverFinalize += duration;
    }
  };
  measure(library, 'hashDeviceMediaItems', totals, 'hash');
  measure(library, 'hashDeviceMediaItem', totals, 'hash');
  // Count transfer source checks, excluding routine status-cache metadata reads as before.
  measure(
    library,
    'resolveDeviceMediaItemVersionDetails',
    totals,
    'hash',
    (_item, requireTimestamp) => requireTimestamp
  );
  measure(app.get(MediaService), 'prepareMediaManifest', totals, 'prepareManifest');
  vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
  const manifests = [];
  async function run(label) {
    for (const key of Object.keys(totals)) totals[key] = 0;
    const result = await replay(client, manifests, totals, label);
    report(label, result);
    return result;
  }
  const cpuStart = process.cpuUsage();
  const cold = await run('Cold');
  expect(cold).toMatchObject({ inspected: files.length, bytesHashed: bytes, sentBytes: bytes });
  expect(cold.uploaded + cold.finalizeConflicts).toBe(files.length);
  let pending = cold.finalizeConflicts;
  let totalMs = cold.elapsedMs;
  for (let attempt = 1; pending && attempt <= 3; attempt++) {
    const recovery = await run('Recovery ' + attempt);
    expect(recovery.uploaded + recovery.finalizeConflicts).toBe(pending);
    expect(recovery.sentBytes).toBe(0);
    totalMs += recovery.elapsedMs;
    pending = recovery.finalizeConflicts;
  }
  expect(pending).toBe(0);
  const coldEnd = Date.now();
  const backlog = files.length - readyAt.size;
  await vi.waitFor(() => expect(readyAt.size).toBe(files.length), { timeout: 300_000 });
  const cpu = process.cpuUsage(cpuStart);
  const sessions = await prisma.deviceMediaUploadSession.findMany({
    where: { status: 'committed' },
    select: { mediaId: true, completedAt: true },
  });
  expect(sessions).toHaveLength(files.length);
  expect(
    await prisma.media.count({ where: { OR: [{ thumbnailPath: null }, { derivativeDueAt: { not: null } }] } })
  ).toBe(0);
  const readyMs = sessions.map(({ mediaId, completedAt }) => readyAt.get(mediaId) - completedAt.getTime());
  const percentile = (values, p) => Math.round(values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]);
  report('Processing', {
    finalizeP50: percentile(finalizeMs, 0.5),
    finalizeP95: percentile(finalizeMs, 0.95),
    readyP50: percentile(readyMs, 0.5),
    readyP95: percentile(readyMs, 0.95),
    backlog,
    drainMs: Math.max(0, Math.max(...readyAt.values()) - coldEnd),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  });
  const warm = await run('Unchanged');
  expect(warm).toMatchObject({
    inspected: files.length,
    uploaded: 0,
    deduplicated: files.length,
    bytesHashed: 0,
    sentBytes: 0,
    counts: { check: 0, start: 0, chunk: 0, finalize: 0 },
  });
  const integrity = await verify(client, prisma, tempDir, files, manifests);
  report('Complete', {
    totalMs,
    MiBperSecond: Number(((bytes * 1000) / (1024 ** 2 * totalMs)).toFixed(2)),
    ...integrity,
  });
});
