import { transferChunkSize, type GalleryTransferSnapshot } from '@repo/shared/common';
import type { GalleryStatsResponse } from '@repo/shared/server';
import fs from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import {
  type CoreFixture,
  changePhotos,
  startCore,
  expectJson,
  expectStatus,
  httpRequest,
  setupTransfer,
  type TransferFixture,
  sha256,
} from '../fixtures/core';
import { DeviceMediaService } from '#build/services/device-media.service';
import { GalleryService } from '#build/services/gallery.service';

let fixture: CoreFixture;
let team: TransferFixture;
let post: TransferFixture['post'];
let storage: string;
const shelfId = 'from';
const target = 'to';
const capturedAt = new Date('2024-07-14T15:00:00Z');

beforeAll(async () => {
  fixture = await startCore();
  storage = join(fixture.tempDir, 'storage');
  team = await setupTransfer(fixture, 'gallery', [shelfId, target]);
  post = team.post;
  for (const id of [shelfId, target]) fs.mkdirSync(join(storage, id), { recursive: true });
}, 120_000);

async function seed(stem: string, large = false) {
  const files = ['.jpg', '.jpg.xmp', '.mov'].map((suffix, index) => {
    const originalName = stem + suffix;
    const bytes = large && !index ? Buffer.alloc(transferChunkSize + 9, 88) : Buffer.from(originalName);
    fs.writeFileSync(join(storage, shelfId, originalName), bytes);
    return {
      originalName,
      path: shelfId + '/' + originalName,
      size: bytes.length,
      displayable: index !== 1,
      role: ['main', 'sidecar:xmp', 'paired-video'][index],
      hash: sha256(bytes),
    };
  });
  const item = await fixture.prisma.media.create({
    data: {
      shelfId,
      ownerId: team.userId,
      stemKey: stem,
      capturedAt,
      metadata: { captureDateEdited: true },
      hash: files[0].hash,
      path: files[0].path,
      files: { create: files },
      albums: { create: { name: stem, shelfId, capturedAt, ownerId: team.userId } },
    },
    include: { albums: true, files: true },
  });
  return { ...item, origin: { mediaId: item.id, shelfId, version: item.updatedAt.toISOString() } };
}

async function begin(item: Awaited<ReturnType<typeof seed>>, action = 'move', localTransfer = false) {
  const { id, publicKey } = await post('start', { shelfId: target, action });
  const request = { ...item.origin, action, id, publicKey, destinationShelfId: localTransfer ? target : undefined };
  const { ticket, ...manifest }: GalleryTransferSnapshot = await post('snapshot', request);
  const commit = { id, ...manifest };
  const local = { ...commit, localShelfId: shelfId };
  const relay = (count = manifest.entries.length) =>
    team.relay(id, manifest.entries.slice(0, count), (fileId, offset) => ({
      shelfId,
      mediaId: item.id,
      fileId,
      offset,
    }));
  return { id, commit, local, ticket, request, relay };
}

const get = (id: string) =>
  fixture.prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true, albums: true } });

it('allows archive reads without edit access and rechecks the shelf and main file between chunks', async () => {
  const source = await seed('archive', true);
  const main = source.files.find((file) => file.path === source.path)!;
  const sidecar = source.files.find((file) => file.role === 'sidecar:xmp')!;
  const request = (route: string, body: object, status = 200) =>
    expectStatus(
      status,
      httpRequest(team.url + '/files/archive/' + route, { token: team.token, method: 'POST', body })
    );
  const selection = { shelfId, items: [source.id, source.id] };
  const chunk = { shelfId, mediaId: source.id, fileId: main.id, offset: 0 };
  const membership = { shelfId, userId: team.userId };
  await team.access(shelfId, 'read');
  try {
    await fixture.prisma.mediaFile.update({ where: { id: sidecar.id }, data: { available: false } });
    const manifest = await request('originals', selection);
    expect(await manifest.json()).toEqual([
      {
        mediaId: source.id,
        fileId: main.id,
        name: main.originalName,
        size: Number(main.size),
        sha256: main.hash,
        modifiedAt: null,
      },
    ]);
    await fixture.prisma.mediaFile.update({ where: { id: sidecar.id }, data: { available: true } });
    await request('read', { ...chunk, fileId: sidecar.id }, 409);
    await request('read', { ...chunk, shelfId: target }, 400);
    await request('read', { ...chunk, offset: -1 }, 400);
    const first = await request('read', chunk);
    expect(first.headers.get('cache-control')).toContain('no-store');
    expect((await first.arrayBuffer()).byteLength).toBe(transferChunkSize);
    const next = { ...chunk, offset: transferChunkSize };
    await fixture.prisma.shelfMember.delete({ where: { shelfId_userId: membership } });
    await request('read', next, 401);
    await request('originals', selection, 401);
    await fixture.prisma.shelfMember.create({ data: { ...membership, access: 'read' } });
    expect(await (await request('read', next)).text()).toBe('XXXXXXXXX');
    await fixture.prisma.media.update({ where: { id: source.id }, data: { deletedAt: new Date() } });
    await request('read', next, 400);
    await request('originals', selection, 400);
  } finally {
    await fixture.prisma.shelfMember.upsert({
      where: { shelfId_userId: membership },
      create: { ...membership, access: 'edit' },
      update: { access: 'edit' },
    });
    await fixture.prisma.media.delete({ where: { id: source.id } });
  }
});

it('copies a whole bundle locally, numbers all names together and skips a complete duplicate without authorizing Trash', async () => {
  const source = await seed('sun');
  const job = await begin(source, 'copy', true);
  expect(job.ticket).toBeUndefined();
  const directory = join(storage, target, '_media', '2024', '07');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(join(directory, 'sun.txt'), 'existing');
  const receipt = await post('commit', job.local);
  expect(receipt).toMatchObject({ filePath: 'sun (1).jpg', duplicate: false });
  expect(await post('commit', job.local)).toEqual(receipt);
  const saved = await get(job.id);
  expect(saved).toMatchObject({ shelfId: target, capturedAt, metadata: { captureDateEdited: true }, albums: [] });
  expect(saved.files).toHaveLength(3);
  for (const file of source.files) {
    const copy = saved.files.find((candidate) => candidate.role === file.role)!;
    expect(copy.originalName).toBe(file.originalName.replace('sun', 'sun (1)'));
    expect(fs.readFileSync(join(storage, copy.path))).toEqual(fs.readFileSync(join(storage, file.path)));
  }
  expect(fs.readFileSync(join(directory, 'sun.txt'), 'utf8')).toBe('existing');
  const duplicate = await begin(source);
  expect(await post('commit', duplicate.local)).toEqual({ duplicate: true, filePath: 'sun (1).jpg' });
  expect(await get(source.id)).toMatchObject({ deletedAt: null, albums: source.albums });
  expect(await fixture.prisma.media.count({ where: { shelfId: target, hash: source.hash } })).toBe(1);
});

it('relays bounded chunks, refuses incomplete and altered manifests, verifies cleanup retries and updates album, receipt and storage', async () => {
  const source = await seed('wave', true);
  const usage = async () => {
    const { shelves }: GalleryStatsResponse = await expectJson(
      200,
      httpRequest(team.url + '/gallery/stats', { token: team.token })
    );
    return {
      trashed: shelves.find((shelf) => shelf.shelfId === shelfId)!.trash.count,
      bytes: shelves.find((shelf) => shelf.shelfId === target)!.files.bytes,
    };
  };
  const before = await usage();
  const receipt = await fixture.prisma.deviceMediaReceipt.create({
    data: {
      userId: team.userId,
      installationId: 'phone',
      sourceId: 'library',
      assetId: 'one',
      mediaId: source.id,
      manifestKey: 'key',
      manifest: source.files.map(({ role, hash }) => ({ role, sha256: hash })),
    },
  });
  const job = await begin(source);
  await job.relay(1);
  await post('commit', job.commit, 409);
  expect(await fixture.prisma.media.count({ where: { id: job.id } })).toBe(0);
  await job.relay();
  await post('commit', { ...job.commit, entries: job.commit.entries.slice(0, 1) }, 409);
  await post('commit', { id: job.id, digest: job.commit.digest, challenge: job.commit.challenge }, 409, 'files');
  await team.access(target, 'read');
  await post('commit', job.commit, 403);
  await team.access(target, 'edit');
  const published = await post('commit', job.commit);
  const cleanup = { ticket: job.ticket, signature: published.signature };
  await post('complete', { ...cleanup, signature: 'A'.repeat(86) }, 409);
  await post('complete', cleanup, 409, 'files');
  await team.access(shelfId, 'read');
  await post('complete', cleanup, 403);
  await team.access(shelfId, 'edit');
  expect((await get(source.id)).deletedAt).toBeNull();
  expect(await post('commit', job.commit)).toEqual(published);
  await post('complete', cleanup);
  await post('complete', cleanup);
  const moved = await get(source.id);
  expect(moved.deletedAt).toBeInstanceOf(Date);
  expect(moved.albums[0].capturedAt).toBeNull();
  expect((await get(job.id)).albums).toEqual([]);
  expect(await fixture.prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
    state: 'trashed',
    mediaId: source.id,
    movedToId: null,
  });
  expect(await usage()).toEqual({
    trashed: before.trashed + source.files.length,
    bytes: before.bytes + source.files.reduce((sum, file) => sum + Number(file.size), 0),
  });
  await expectStatus(200, changePhotos(team.url, team.token, 'restore', shelfId, [source.id]));
  await post('complete', cleanup, 409);
  expect(await get(source.id)).toMatchObject({ deletedAt: null, albums: [{ capturedAt }] });
  expect(await fixture.prisma.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
    state: 'active',
    mediaId: source.id,
  });
});

it('rejects stale selections, changed sources, damaged destinations and partial duplicates', async () => {
  const source = await seed('sky');
  const job = await begin(source);
  await post('snapshot', { ...job.request, version: capturedAt.toISOString() }, 409);
  await team.access(shelfId, 'read');
  await post('snapshot', { ...job.request, action: 'copy' }, 403);
  await post('commit', job.local, 403);
  await team.access(shelfId, 'edit');
  const alias = join(storage, 'linked-source.jpg');
  fs.linkSync(join(storage, source.path), alias);
  try {
    await post('snapshot', job.request, 409);
    await post('commit', job.local, 409);
  } finally {
    fs.unlinkSync(alias);
  }
  const result = await post('commit', job.local);
  fs.writeFileSync(join(storage, shelfId, 'sky.jpg.xmp'), 'new.jpg.xmp');
  await post('complete', { ticket: job.ticket, signature: result.signature }, 409);
  expect((await get(source.id)).deletedAt).toBeNull();
  fs.writeFileSync(join(storage, target, '_media', '2024', '07', 'sky.jpg'), 'damaged');
  await post('commit', job.local, 409);
  await fixture.prisma.mediaFile.deleteMany({ where: { mediaId: job.id, role: 'sidecar:xmp' } });
  const duplicate = await begin(source);
  expect(await post('commit', duplicate.local, 409)).toMatchObject({
    message: 'api.photo.transferConflict',
  });
  expect((await get(source.id)).deletedAt).toBeNull();
});

it('rechecks both ends of local moves and never republishes a removed destination on retry', async () => {
  const source = await seed('lake');
  const job = await begin(source, 'move', true);
  const { signature } = await post('commit', job.local);
  const cleanup = { ticket: job.ticket, signature };
  await team.access(target, 'read');
  await post('complete', cleanup, 403);
  await team.access(target, 'edit');
  const saved = await get(job.id);
  const sidecar = join(storage, saved.files.find((file) => file.role === 'sidecar:xmp')!.path);
  fs.writeFileSync(sidecar, 'fake.jpg.xmp');
  await post('complete', cleanup, 409);
  expect((await get(source.id)).deletedAt).toBeNull();
  fs.writeFileSync(sidecar, 'lake.jpg.xmp');
  await post('complete', cleanup);
  expect((await get(source.id)).deletedAt).toBeInstanceOf(Date);
  await fixture.prisma.media.delete({ where: { id: job.id } });
  await post('commit', job.local, 409);
  expect(await fixture.prisma.media.count({ where: { id: job.id } })).toBe(0);
});

it('rebuilds the verified destination without adopting a copy and unpairs it on Personal restore', async () => {
  const gallery = fixture.app.get(GalleryService);
  const personal = 'personal-member';
  const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  const hash = sha256(photo);
  const asset = { sourceId: 'camera', assetId: 'image', components: [{ role: 'main', sha256: hash }] };
  const check = async (auth = team.token) => {
    const body = { installationId: 'phone', assets: [asset] };
    return (
      await expectJson(
        201,
        httpRequest(team.url + '/gallery/device-media/check', { token: auth, method: 'POST', body })
      )
    ).results[0];
  };
  const path = personal + '/original.jpg';
  fs.mkdirSync(join(storage, personal), { recursive: true });
  fs.writeFileSync(join(storage, path), photo);
  const item = await fixture.prisma.media.create({
    data: {
      shelfId: personal,
      ownerId: team.userId,
      path,
      hash,
      stemKey: 'original',
      capturedAt,
      files: { create: { path, hash, size: photo.length, originalName: 'original.jpg', displayable: true } },
    },
  });
  await fixture.app.get(DeviceMediaService).commitReceipt({
    userId: team.userId,
    installationId: 'phone',
    sourceId: asset.sourceId,
    assetId: asset.assetId,
    mediaId: item.id,
    manifest: asset.components,
  });
  const transfer = async (destinationShelfId: string, action: string) => {
    const { id, publicKey } = await post('start', { shelfId: destinationShelfId, action });
    const { ticket, ...manifest } = await post('snapshot', {
      id,
      publicKey,
      action,
      mediaId: item.id,
      shelfId: personal,
      destinationShelfId,
      version: item.updatedAt.toISOString(),
    });
    const { signature } = await post('commit', { id, ...manifest, localShelfId: personal });
    if (ticket) await post('complete', { ticket, signature });
    return id;
  };
  await transfer(shelfId, 'copy');
  expect(await check()).not.toHaveProperty('movedTo');
  const moved = await transfer(target, 'move');
  expect(await check()).toMatchObject({ movedTo: { mediaId: moved } });
  expect(await check(team.owner)).not.toHaveProperty('movedTo');
  gallery.scan(team.userId, { reset: true });
  await vi.waitFor(() => expect(gallery.getScanStatus().status).toBe('completed'), { timeout: 15_000 });
  const rebuilt = await check();
  expect(rebuilt).toMatchObject({ status: 'in-server-trash', movedTo: { shelfId: target } });
  expect(rebuilt.movedTo.mediaId).not.toBe(moved);
  expect((await get(rebuilt.movedTo.mediaId)).hash).toBe(hash);
  await expectStatus(200, changePhotos(team.url, team.token, 'restore', personal, [rebuilt.mediaId]));
  expect(await check()).toMatchObject({ status: 'on-server', mediaId: rebuilt.mediaId });
  expect(await check()).not.toHaveProperty('movedTo');
}, 30_000);
