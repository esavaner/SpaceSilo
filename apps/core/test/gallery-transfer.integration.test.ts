import type { GalleryTransferSnapshot } from '@repo/shared/common';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import { coreFixture, expectStatus, httpRequest, importBuilt, setupTransferGroups } from './core-fixture';

const startCore = coreFixture();
let fixture: Awaited<ReturnType<typeof startCore>>;
let url: string;
let access: Awaited<ReturnType<typeof setupTransferGroups>>['access'];
let token: string;
let owner: string;
let userId: string;
let storage: string;
const groupId = 'from';
const target = 'to';
const capturedAt = new Date('2024-07-14T15:00:00Z');

beforeAll(async () => {
  fixture = await startCore({ http: true });
  storage = join(fixture.tempDir, 'storage');
  ({ url, userId, token, owner, access } = await setupTransferGroups(fixture, [groupId, target]));
  for (const id of [groupId, target]) fs.mkdirSync(join(storage, id), { recursive: true });
}, 120_000);

async function seed(stem: string, large = false) {
  const files = ['.jpg', '.jpg.xmp', '.mov'].map((suffix, index) => {
    const originalName = stem + suffix;
    const bytes = large && !index ? Buffer.alloc(2 * 1024 * 1024 + 9, 88) : Buffer.from(originalName);
    fs.writeFileSync(join(storage, groupId, originalName), bytes);
    return {
      originalName,
      path: groupId + '/' + originalName,
      size: bytes.length,
      displayable: index !== 1,
      role: ['main', 'sidecar:xmp', 'paired-video'][index],
      hash: createHash('sha256').update(bytes).digest('hex'),
    };
  });
  const item = await fixture.prisma.media.create({
    data: {
      groupId,
      ownerId: userId,
      url: '',
      stemKey: stem,
      capturedAt,
      metadata: { captureDateEdited: true },
      hash: files[0].hash,
      path: files[0].path,
      files: { create: files },
      albums: { create: { name: stem, groupId, capturedAt, ownerId: userId } },
    },
    include: { albums: true, files: true },
  });
  return { ...item, origin: { mediaId: item.id, groupId, version: item.updatedAt.toISOString() } };
}

const post = (step: string, body: object, status = 201, resource = 'gallery') =>
  expectStatus(status, httpRequest(url + '/' + resource + '/transfer/' + step, { token, method: 'POST', body }));

async function begin(item: Awaited<ReturnType<typeof seed>>, action = 'move', localTransfer = false) {
  const { id, publicKey } = await (await post('start', { groupId: target, action })).json();
  const request = { ...item.origin, action, id, publicKey, destinationGroupId: localTransfer ? target : undefined };
  const { ticket, ...manifest }: GalleryTransferSnapshot = await (await post('snapshot', request)).json();
  const commit = { id, ...manifest };
  const local = { ...commit, localGroupId: groupId };
  const relay = async (count = manifest.entries.length) => {
    for (const { path, sha256, size } of manifest.entries.slice(0, count)) {
      let { offset } = await (await post('prepare', { id, path, sha256, size }, 201, 'files')).json();
      while (offset < size) {
        const response = await post('read', { groupId, mediaId: item.id, fileId: path, offset });
        const bytes = await response.arrayBuffer();
        expect(bytes.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024);
        const params = new URLSearchParams({ id, path, offset: String(offset) });
        const written = await expectStatus(
          201,
          fetch(url + '/files/transfer/write?' + params, {
            method: 'POST',
            body: bytes,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
          })
        );
        offset = (await written.json()).offset;
      }
    }
  };
  return { id, commit, local, ticket, request, relay };
}

const get = (id: string) =>
  fixture.prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true, albums: true } });

it('allows archive reads without edit access and rechecks the group and main file between chunks', async () => {
  const source = await seed('archive', true);
  const main = source.files.find((file) => file.path === source.path)!;
  const sidecar = source.files.find((file) => file.role === 'sidecar:xmp')!;
  const request = (route: string, body: object, status = 200) =>
    expectStatus(status, httpRequest(url + '/files/archive/' + route, { token, method: 'POST', body }));
  const selection = { groupId, items: [source.id, source.id] };
  const chunk = { groupId, mediaId: source.id, fileId: main.id, offset: 0 };
  const membership = { groupId, userId };
  await access(groupId, 'read');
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
    await request('read', { ...chunk, groupId: target }, 400);
    await request('read', { ...chunk, offset: -1 }, 400);
    const first = await request('read', chunk);
    expect(first.headers.get('cache-control')).toContain('no-store');
    expect((await first.arrayBuffer()).byteLength).toBe(2 * 1024 * 1024);
    const next = { ...chunk, offset: 2 * 1024 * 1024 };
    await fixture.prisma.groupMember.delete({ where: { groupId_userId: membership } });
    await request('read', next, 401);
    await request('originals', selection, 401);
    await fixture.prisma.groupMember.create({ data: { ...membership, access: 'read' } });
    expect(await (await request('read', next)).text()).toBe('XXXXXXXXX');
    await fixture.prisma.media.update({ where: { id: source.id }, data: { deletedAt: new Date() } });
    await request('read', next, 400);
    await request('originals', selection, 400);
  } finally {
    await fixture.prisma.groupMember.upsert({
      where: { groupId_userId: membership },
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
  const receipt = await (await post('commit', job.local)).json();
  expect(receipt).toMatchObject({ filePath: 'sun (1).jpg', duplicate: false });
  expect(await (await post('commit', job.local)).json()).toEqual(receipt);
  const saved = await get(job.id);
  expect(saved).toMatchObject({ groupId: target, capturedAt, metadata: { captureDateEdited: true }, albums: [] });
  expect(saved.files).toHaveLength(3);
  for (const file of source.files) {
    const copy = saved.files.find((candidate) => candidate.role === file.role)!;
    expect(copy.originalName).toBe(file.originalName.replace('sun', 'sun (1)'));
    expect(fs.readFileSync(join(storage, copy.path))).toEqual(fs.readFileSync(join(storage, file.path)));
  }
  expect(fs.readFileSync(join(directory, 'sun.txt'), 'utf8')).toBe('existing');
  const duplicate = await begin(source);
  expect(await (await post('commit', duplicate.local)).json()).toEqual({ duplicate: true, filePath: 'sun (1).jpg' });
  expect(await get(source.id)).toMatchObject({ deletedAt: null, albums: source.albums });
  expect(await fixture.prisma.media.count({ where: { groupId: target, hash: source.hash } })).toBe(1);
});

it('relays bounded chunks, refuses incomplete and altered manifests, verifies cleanup retries and updates album, receipt and storage', async () => {
  const source = await seed('wave', true);
  const receipt = await fixture.prisma.deviceMediaReceipt.create({
    data: {
      userId,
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
  await access(target, 'read');
  await post('commit', job.commit, 403);
  await access(target, 'edit');
  const published = await (await post('commit', job.commit)).json();
  const cleanup = { ticket: job.ticket, signature: published.signature };
  await post('complete', { ...cleanup, signature: 'A'.repeat(86) }, 409);
  await post('complete', cleanup, 409, 'files');
  await access(groupId, 'read');
  await post('complete', cleanup, 403);
  await access(groupId, 'edit');
  expect((await get(source.id)).deletedAt).toBeNull();
  expect(await (await post('commit', job.commit)).json()).toEqual(published);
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
  const stats = await (await expectStatus(200, httpRequest(url + '/gallery/stats', { token }))).json();
  expect(stats.groups.find((group: { groupId: string }) => group.groupId === groupId).trash.count).toBe(3);
  expect(stats.groups.find((group: { groupId: string }) => group.groupId === target).storageSize).toBeGreaterThan(
    2 * 1024 * 1024
  );
  await expectStatus(
    200,
    httpRequest(url + '/gallery/photo/restore', {
      token,
      method: 'PATCH',
      body: { photoIds: [source.id] },
    })
  );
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
  await access(groupId, 'read');
  await post('snapshot', { ...job.request, action: 'copy' }, 403);
  await post('commit', job.local, 403);
  await access(groupId, 'edit');
  const result = await (await post('commit', job.local)).json();
  fs.writeFileSync(join(storage, groupId, 'sky.jpg.xmp'), 'new.jpg.xmp');
  await post('complete', { ticket: job.ticket, signature: result.signature }, 409);
  expect((await get(source.id)).deletedAt).toBeNull();
  fs.writeFileSync(join(storage, target, '_media', '2024', '07', 'sky.jpg'), 'damaged');
  await post('commit', job.local, 409);
  await fixture.prisma.mediaFile.deleteMany({ where: { mediaId: job.id, role: 'sidecar:xmp' } });
  const duplicate = await begin(source);
  expect(await (await post('commit', duplicate.local, 409)).json()).toMatchObject({
    message: 'api.photo.transferConflict',
  });
  expect((await get(source.id)).deletedAt).toBeNull();
});

it('rechecks both ends of local moves and never republishes a removed destination on retry', async () => {
  const source = await seed('lake');
  const job = await begin(source, 'move', true);
  const { signature } = await (await post('commit', job.local)).json();
  const cleanup = { ticket: job.ticket, signature };
  await access(target, 'read');
  await post('complete', cleanup, 403);
  await access(target, 'edit');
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
  const { DeviceMediaService } = await importBuilt<typeof import('../src/services/device-media.service')>(
    'services/device-media.service'
  );
  const { GalleryService } =
    await importBuilt<typeof import('../src/services/gallery.service')>('services/gallery.service');
  const gallery = fixture.app.get(GalleryService);
  const personal = 'personal-member';
  const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  const hash = createHash('sha256').update(photo).digest('hex');
  const asset = { sourceId: 'camera', assetId: 'image', components: [{ role: 'main', sha256: hash }] };
  const check = async (auth = token) => {
    const body = { installationId: 'phone', assets: [asset] };
    const result = await expectStatus(
      201,
      httpRequest(url + '/gallery/device-media/check', { token: auth, method: 'POST', body })
    );
    return (await result.json()).results[0];
  };
  const path = personal + '/original.jpg';
  fs.mkdirSync(join(storage, personal), { recursive: true });
  fs.writeFileSync(join(storage, path), photo);
  const item = await fixture.prisma.media.create({
    data: {
      groupId: personal,
      ownerId: userId,
      path,
      hash,
      stemKey: 'original',
      url: '',
      capturedAt,
      files: { create: { path, hash, size: photo.length, originalName: 'original.jpg', displayable: true } },
    },
  });
  await fixture.app.get(DeviceMediaService).commitReceipt({
    userId,
    installationId: 'phone',
    sourceId: asset.sourceId,
    assetId: asset.assetId,
    mediaId: item.id,
    manifest: asset.components,
  });
  const transfer = async (destinationGroupId: string, action: string) => {
    const { id, publicKey } = await (await post('start', { groupId: destinationGroupId, action })).json();
    const { ticket, ...manifest } = await (
      await post('snapshot', {
        id,
        publicKey,
        action,
        mediaId: item.id,
        groupId: personal,
        destinationGroupId,
        version: item.updatedAt.toISOString(),
      })
    ).json();
    const { signature } = await (await post('commit', { id, ...manifest, localGroupId: personal })).json();
    if (ticket) await post('complete', { ticket, signature });
    return id;
  };
  await transfer(groupId, 'copy');
  expect(await check()).not.toHaveProperty('movedTo');
  const moved = await transfer(target, 'move');
  expect(await check()).toMatchObject({ movedTo: { mediaId: moved } });
  expect(await check(owner)).not.toHaveProperty('movedTo');
  gallery.scan(userId, { reset: true });
  await vi.waitFor(() => expect(gallery.getScanStatus().status).toBe('completed'), { timeout: 15000 });
  const rebuilt = await check();
  expect(rebuilt).toMatchObject({ status: 'in-server-trash', movedTo: { groupId: target } });
  expect(rebuilt.movedTo.mediaId).not.toBe(moved);
  expect((await get(rebuilt.movedTo.mediaId)).hash).toBe(hash);
  await expectStatus(
    200,
    httpRequest(url + '/gallery/photo/restore', {
      token,
      method: 'PATCH',
      body: { photoIds: [rebuilt.mediaId] },
    })
  );
  expect(await check()).toMatchObject({ status: 'on-server', mediaId: rebuilt.mediaId });
  expect(await check()).not.toHaveProperty('movedTo');
});
