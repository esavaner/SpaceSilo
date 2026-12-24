import type { MediaJobAction, SettingsResponse, MediaJobResponse, MediaStorageStats } from '@repo/shared/common';
import fs from 'node:fs';
import { mkdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';
import {
  type CoreFixture,
  coreFixture,
  expectStatus,
  httpRequest,
  setupOwner,
  importBuilt,
  uploadForm,
} from './core-fixture';

const startCore = coreFixture();
let fixture: CoreFixture;
let url: string;
let token: string;

beforeAll(async () => {
  fixture = await startCore();
  url = fixture.apiUrl;
  token = await setupOwner(url);
}, 120_000);

const request = (path = '', method = 'GET', body?: object) =>
  httpRequest(url + '/settings' + path, { token, method, body });
const getSettings = async (): Promise<SettingsResponse> => (await expectStatus(200, request())).json();
const state = async (): Promise<MediaJobResponse> => (await expectStatus(200, request('/media/jobs'))).json();
const storage = async (): Promise<MediaStorageStats> => (await expectStatus(200, request('/media/storage'))).json();
const hasPreviews = async () => (await expectStatus(200, request('/media/has-previews'))).json();
const save = (settings: SettingsResponse) => expectStatus(200, request('', 'PATCH', settings));
const start = (action: MediaJobAction) => request('/media/jobs', 'POST', { action });
async function finish(action: MediaJobAction, total: number, failed = 0) {
  await vi.waitFor(
    async () => {
      expect((await state()).job).toMatchObject({ action, status: 'completed', total, processed: total, failed });
    },
    { timeout: 5000 }
  );
}

async function upload(name: string, original: Buffer) {
  const body = uploadForm(name, original);
  const response = await expectStatus(201, httpRequest(url + '/gallery/photo', { method: 'POST', token, body }));
  const { id } = await response.json();
  return fixture.prisma.media.findUniqueOrThrow({ where: { id } });
}

async function read(id: string, kind: 'thumbnail' | 'preview', mime = 'image/jpeg') {
  const response = await expectStatus(200, httpRequest(url + '/gallery/photo/' + id + '/' + kind, { token }));
  expect(response.headers.get('content-type')).toContain(mime);
  expect(response.headers.get('cache-control')).not.toContain('immutable');
  return Buffer.from(await response.arrayBuffer());
}

it('switches original serving, clears tracked previews and rebuilds each output independently', async () => {
  const { prisma, tempDir, app } = fixture;
  const settings = await getSettings();
  expect(settings).toMatchObject({ previewsEnabled: true, thumbnailMaxSize: 300, previewMaxSize: 1920 });
  for (const thumbnailMaxSize of [0, 0.1, 8193]) {
    await expectStatus(400, request('', 'PATCH', { ...settings, thumbnailMaxSize }));
  }
  await expectStatus(400, request('', 'PATCH', { ...settings, previewsEnabled: 'false' }));
  await expectStatus(409, start('clearPreviews'));
  const original = await sharp({ create: { width: 400, height: 800, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const photo = await upload('portrait.png', original);
  const galleryItem = async () => {
    const response = await expectStatus(200, httpRequest(url + '/gallery', { token }));
    return (await response.json()).items[0];
  };
  const tile = await galleryItem();
  expect(tile).toMatchObject({
    id: photo.id,
    thumbnailVersion: expect.stringMatching(/^[\w-]{43}$/),
    thumbHash: expect.stringMatching(/^[a-zA-Z0-9+/]{12,44}={0,2}$/),
  });
  expect(JSON.stringify(tile)).not.toContain('thumbnails/');
  expect(await read(photo.id, 'preview', 'image/png')).toEqual(original);
  const old = await read(photo.id, 'thumbnail');
  expect(await sharp(old).metadata()).toMatchObject({ width: 150, height: 300 });
  expect(await storage()).toEqual({
    originals: { count: 1, bytes: original.length },
    thumbnails: { count: 1, bytes: old.length },
    previews: { count: 1, bytes: original.length },
  });
  const stats = async () => (await expectStatus(200, httpRequest(url + '/gallery/stats', { token }))).json();
  const derivatives = { thumbnails: { count: 1, bytes: old.length }, previews: { count: 1, bytes: original.length } };
  expect(await stats()).toMatchObject({
    totalFiles: 1,
    storageSize: original.length,
    indexedImages: 1,
    trash: { count: 0, bytes: 0 },
    derivatives,
  });
  const photoAction = (action: string) =>
    expectStatus(
      200,
      httpRequest(url + '/gallery/photo/' + action, {
        token,
        method: 'PATCH',
        body: { photoIds: [photo.id] },
      })
    );
  await photoAction('trash');
  expect(await stats()).toMatchObject({
    totalFiles: 0,
    storageSize: 0,
    indexedImages: 0,
    trash: { count: 1, bytes: original.length },
    derivatives,
  });
  await photoAction('restore');
  const updated = { ...settings, previewsEnabled: true, thumbnailMaxSize: 120, previewMaxSize: 240 };
  await save(updated);
  await expectStatus(201, start('previews'));
  await finish('previews', 1);
  expect((await galleryItem()).thumbnailVersion).toBe(tile.thumbnailVersion);
  const smaller = await read(photo.id, 'preview');
  expect(await sharp(smaller).metadata()).toMatchObject({ width: 120, height: 240 });
  expect((await storage()).previews.bytes).toBe(smaller.length);
  expect(await read(photo.id, 'thumbnail')).toEqual(old);

  const { MediaDerivativesService } = await importBuilt<typeof import('../src/services/media-derivatives.service')>(
    'services/media-derivatives.service'
  );
  const assets = app.get(MediaDerivativesService);
  const generate = assets.generate.bind(assets);
  const ready = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const spy = vi.spyOn(assets, 'generate').mockImplementationOnce((options) =>
    generate({
      ...options,
      verify: async () => {
        ready.resolve();
        await gate.promise;
      },
    })
  );
  try {
    await expectStatus(201, start('thumbnails'));
    await ready.promise;
    await expectStatus(409, start('previews'));
    await expectStatus(409, request('', 'PATCH', settings));
    expect((await state()).job).toMatchObject({ status: 'running', total: 1, processed: 0 });
    expect(await read(photo.id, 'thumbnail')).toEqual(old);
    expect(await read(photo.id, 'preview')).toEqual(smaller);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
  await finish('thumbnails', 1);
  expect((await galleryItem()).thumbnailVersion).not.toBe(tile.thumbnailVersion);
  const item = () => httpRequest(url + '/gallery/photo/' + photo.id, { token }).then((response) => response.json());
  expect(await item()).toMatchObject({
    thumbnailPath: expect.stringMatching(/thumbnail\?v=1$/),
    previewPath: expect.stringMatching(/preview\?v=1$/),
  });
  const next = await read(photo.id, 'thumbnail');
  expect(await sharp(next).metadata()).toMatchObject({ width: 60, height: 120 });
  expect((await storage()).thumbnails).toEqual({ count: 1, bytes: next.length });

  await save({ ...updated, previewsEnabled: false });
  expect(await hasPreviews()).toBe(true);
  await expectStatus(409, start('previews'));
  expect((await item()).previewPath).toMatch(/\/file$/);
  expect(await read(photo.id, 'preview', 'image/png')).toEqual(original);
  const other = await upload('other.jpg', await sharp(original).jpeg().toBuffer());
  expect((await storage()).previews.count).toBe(1);
  const preview = await prisma.mediaDerivative.findFirstOrThrow({ where: { path: { startsWith: 'previews/' } } });
  await expectStatus(201, start('clearPreviews'));
  await finish('clearPreviews', 1);
  expect(await hasPreviews()).toBe(false);
  await expect(stat(join(tempDir, 'appdata', preview.path))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await read(photo.id, 'preview', 'image/png')).toEqual(original);
  expect((await storage()).previews).toEqual({ count: 0, bytes: 0 });
  expect(await readFile(join(tempDir, 'storage', photo.path))).toEqual(original);
  expect(await read(photo.id, 'thumbnail')).toEqual(next);

  await save(settings);
  expect(await read(photo.id, 'preview', 'image/png')).toEqual(original);
  expect((await storage()).previews.count).toBe(1);
  await expectStatus(201, start('previews'));
  await finish('previews', 2);
  expect(await read(photo.id, 'preview', 'image/png')).toEqual(original);
  expect((await storage()).previews.count).toBe(2);

  const base = url + '/gallery/photo/' + photo.id;
  const ticket = await expectStatus(201, httpRequest(base + '/viewer-token', { token, method: 'POST' }));
  const viewer = base + '/preview?viewerToken=' + (await ticket.json()).token;
  expect(Buffer.from(await (await expectStatus(200, httpRequest(viewer, {}))).arrayBuffer())).toEqual(original);
  // A different, decodable image at the same path must not be cached under the original's hash.
  await writeFile(join(tempDir, 'storage', photo.path), await sharp(original).negate().png().toBuffer());
  await expectStatus(404, httpRequest(viewer, {}));
  await expectStatus(404, httpRequest(base + '/preview', { token }));
  await expectStatus(201, start('thumbnails'));
  await finish('thumbnails', 2, 1);
  expect(await read(photo.id, 'thumbnail')).toEqual(next);
  expect(await sharp(await read(other.id, 'thumbnail')).metadata()).toMatchObject({ height: 300 });
  const remove = (method: string, action: string) =>
    httpRequest(url + '/gallery/photo/' + action, {
      token,
      method,
      body: { photoIds: [photo.id, other.id] },
    });
  await expectStatus(200, remove('PATCH', 'trash'));
  expect((await storage()).previews.count).toBe(2);
  await expectStatus(200, remove('DELETE', 'permanent'));
  for (const total of Object.values(await storage())) expect(total).toEqual({ count: 0, bytes: 0 });
}, 30_000);

it('shares cached file totals and moves nested content between Files and Trash', async () => {
  const { id: groupId } = await fixture.prisma.group.findFirstOrThrow({ where: { personal: true } });
  const root = join(fixture.tempDir, 'files', groupId);
  await mkdir(join(root, 'nested'), { recursive: true });
  await writeFile(join(root, 'nested', 'a.txt'), 'abc');
  const usage = async (method = 'GET') => {
    const response = await expectStatus(
      method === 'POST' ? 201 : 200,
      httpRequest(url + '/files/storage', { token, method })
    );
    return (await response.json()).groups?.[0];
  };
  const empty = { count: 0, bytes: 0 };
  expect(await usage()).toBeUndefined();
  const first = await usage('POST');
  expect(first).toEqual({ groupId, files: { count: 1, bytes: 3 }, trash: empty, measuredAt: expect.any(Number) });
  expect(await usage()).toEqual(first);
  await writeFile(join(root, 'external.txt'), '1234');
  // A normal request reuses the first measurement even after an out-of-band write.
  expect((await usage()).files).toEqual({ count: 1, bytes: 3 });
  const change = (path: string, method: string, body: object) =>
    expectStatus(method === 'POST' ? 201 : 200, httpRequest(url + path, { token, method, body }));
  const replace = { groupId, newPath: 'nested', conflict: 'replace' };
  const upload = uploadForm('a.txt', 'abcde', { ...replace, name: 'a.txt' });
  await change('/files', 'POST', upload);
  await change('/files/copy', 'POST', { groupId, fileUri: 'nested/a.txt', newPath: 'nested', name: 'b.txt' });
  expect((await usage()).files).toEqual({ count: 2, bytes: 10 });
  upload.set('name', 'c.txt');
  upload.set('file', new Blob(['abc']), 'c.txt');
  await change('/files', 'POST', upload);
  expect((await usage()).files).toEqual({ count: 3, bytes: 13 });
  await change('/files/copy', 'POST', { ...replace, fileUri: 'nested/a.txt', name: 'c.txt' });
  expect((await usage()).files).toEqual({ count: 3, bytes: 15 });
  await change('/files', 'PATCH', { ...replace, fileUri: 'nested/c.txt', name: 'b.txt' });
  expect((await usage()).files).toEqual({ count: 2, bytes: 10 });
  const trash = (fileUri: string) => change('/files', 'DELETE', { groupId, fileUri });
  const action = (action: string) =>
    change('/trash', 'PATCH', { groupIds: [groupId], kind: 'file', ids: 'all', action });
  await trash('nested/a.txt');
  expect(await usage()).toMatchObject({ files: { count: 1, bytes: 5 }, trash: { count: 1, bytes: 5 } });
  await action('restore');
  expect(await usage()).toMatchObject({ files: { count: 2, bytes: 10 }, trash: empty });
  await trash('nested');
  expect(await usage()).toBeUndefined();
  expect(await usage('POST')).toMatchObject({ files: { count: 1, bytes: 4 }, trash: { count: 2, bytes: 10 } });
  {
    const unlink = fs.promises.unlink;
    using remove = vi.spyOn(fs.promises, 'unlink');
    remove.mockImplementationOnce(unlink).mockRejectedValueOnce(new Error('Interrupted purge'));
    const body = { groupIds: [groupId], kind: 'file', ids: 'all', action: 'purge' };
    await expectStatus(500, httpRequest(url + '/trash', { token, method: 'PATCH', body }));
    expect(await usage()).toBeUndefined();
    expect(await usage('POST')).toMatchObject({ files: { count: 1, bytes: 4 }, trash: { count: 1, bytes: 5 } });
  }
  await action('purge');
  expect(await usage()).toBeUndefined();
  expect(await usage('POST')).toMatchObject({ files: { count: 1, bytes: 4 }, trash: empty });
});

it('drops cached totals when a group is removed and its ID is reused', async () => {
  const group = { id: 'measured-group', name: 'Measured' };
  const create = () => expectStatus(201, httpRequest(url + '/groups', { token, method: 'POST', body: group }));
  const remove = () => expectStatus(200, httpRequest(url + '/groups/' + group.id, { token, method: 'DELETE' }));
  await create();
  await expectStatus(201, httpRequest(url + '/files/storage', { token, method: 'POST' }));
  await remove();
  await create();
  const cached = await expectStatus(200, httpRequest(url + '/files/storage', { token }));
  expect(await cached.json()).toEqual({ groups: null });
  await remove();
});

it('shares in-flight measurements, discards them after writes and reconciles external edits on demand', async () => {
  const { FileStorageService } = await importBuilt<typeof import('../src/services/file-storage.service')>(
    'services/file-storage.service'
  );
  const usage = new FileStorageService();
  const group = 'file-cache';
  const root = join(fixture.tempDir, 'files', group);
  await mkdir(root, { recursive: true });
  const first = usage.refresh([group]);
  usage.change(group);
  const second = usage.refresh([group]);
  expect(await Promise.all([first, second])).toEqual([{ groups: null }, { groups: null }]);
  expect(usage.hasSnapshot(group)).toBe(false);

  const file = join(root, 'test.txt');
  await writeFile(file, 'a');
  const [a, b] = await Promise.all([usage.refresh([group]), usage.refresh([group])]);
  expect(a.groups![0]).toBe(b.groups![0]);
  expect(a.groups![0].files.bytes).toBe(1);
  expect(usage.cached([group, 'unmeasured'])).toEqual({ groups: null });
  await writeFile(file, 'abc');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000);
  try {
    expect(usage.cached([group])).toEqual(a);
    expect((await usage.refresh([group])).groups![0].files.bytes).toBe(3);
  } finally {
    clock.mockRestore();
  }
});

it('clears multiple pages without skipping records and keeps a failed deletion available for retry', async () => {
  const { prisma, tempDir } = fixture;
  const settings = await getSettings();
  await save({ ...settings, previewsEnabled: false });
  const directory = join(tempDir, 'appdata', 'previews', 'batch');
  await mkdir(directory, { recursive: true });
  const rows = Array.from({ length: 102 }, (_, index) => ({
    path: 'previews/batch/' + String(index).padStart(3, '0') + '.preview',
    size: 1,
    mimeType: 'image/jpeg',
  }));
  const blocked = join(tempDir, 'appdata', rows[1].path);
  await mkdir(blocked);
  const last = join(tempDir, 'appdata', rows[101].path);
  await writeFile(last, 'x');
  await prisma.mediaDerivative.createMany({ data: rows });
  await expectStatus(201, start('clearPreviews'));
  await finish('clearPreviews', rows.length, 1);
  await expect(stat(last)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await storage()).previews).toEqual({ count: 1, bytes: 1 });
  await rmdir(blocked);
  await expectStatus(201, start('clearPreviews'));
  await finish('clearPreviews', 1);
  expect((await storage()).previews).toEqual({ count: 0, bytes: 0 });
  await save(settings);
}, 15_000);
