import type { TokenPayload } from '@repo/shared/server';
import { promises as fs } from 'node:fs';
import { access, mkdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import sharp from 'sharp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCore, sha256 } from '../fixtures/core';
import { MediaService } from '#build/services/media.service';
import { GalleryService } from '#build/services/gallery.service';

let prisma: import('../../src/common/prisma.service').PrismaService;
let mediaService: MediaService;
let gallery: GalleryService;
let tempDir: string;
let user: TokenPayload;
let shelfId: string;

const coverThumbnailPath = (mediaId: string) => `/api/gallery/photo/${mediaId}/thumbnail`;

let mediaCounter = 0;

async function createMedia({
  albumId,
  capturedAt,
  createdAt,
  deletedAt,
  id,
  thumbnail = true,
}: {
  albumId: string;
  capturedAt: string;
  createdAt?: string;
  deletedAt?: string;
  id?: string;
  thumbnail?: boolean;
}) {
  mediaCounter += 1;
  const name = `photo-${mediaCounter}`;

  return prisma.media.create({
    data: {
      id,
      path: `${name}.jpg`,
      thumbnailPath: thumbnail ? `thumbnails/${name}.jpg` : null,
      hash: `hash-${name}`,
      stemKey: name,
      capturedAt,
      createdAt,
      deletedAt,
      ownerId: user.sub,
      shelfId,
      albums: { connect: { id: albumId } },
    },
    select: { id: true },
  });
}

function createAlbum(album: { name: string; parentId?: string; deletedAt?: string }) {
  return prisma.album.create({
    data: { ...album, ownerId: user.sub, shelfId },
    select: { id: true },
  });
}

async function createReader(email: string) {
  const { id, role } = await prisma.user.create({
    data: { email, name: 'Reader', password: 'unused', role: 'user' },
  });
  await prisma.shelfMember.create({ data: { shelfId, userId: id, access: 'read' } });
  return { ...user, email, sub: id, role };
}

async function findCovers(parentId: string | null) {
  const { items } = await gallery.findAll({ parentAlbumId: parentId, viewMode: 'albums-only', take: 50 }, user);
  return new Map(items.map((item) => [item.id, item.thumbnailPath]));
}

async function indexFile(originalName: string, content: Buffer) {
  const stemKey = parse(originalName).name;
  const filePath = join(tempDir, 'storage', shelfId, originalName);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  const indexed = await mediaService.indexScannedFile({
    ownerId: user.sub,
    shelfId,
    filePath,
    originalName,
    stemKey,
    hash: sha256(content),
    size: content.length,
    modifiedAt: new Date(),
  });
  expect(indexed).toHaveProperty('duplicate', false);
  const media = await prisma.media.findUniqueOrThrow({
    where: { shelfId_stemKey: { shelfId, stemKey } },
    include: { files: true },
  });
  return { media, filePath };
}

function derivativePath(kind: 'thumbnails' | 'previews', capturedAt: Date, hash: string) {
  return join(
    tempDir,
    'appdata',
    kind,
    shelfId,
    String(capturedAt.getUTCFullYear()),
    String(capturedAt.getUTCMonth() + 1).padStart(2, '0'),
    `${hash.slice(0, 16)}.${kind === 'previews' ? 'preview' : 'jpg'}`
  );
}

beforeAll(async () => {
  const fixture = await startCore();
  ({ prisma, tempDir } = fixture);
  const { app } = fixture;
  mediaService = app.get(MediaService);
  gallery = app.get(GalleryService);

  const owner = await prisma.user.create({
    data: { email: 'cover-owner@example.test', name: 'Cover Owner', password: 'irrelevant-hash', role: 'owner' },
    select: { id: true, email: true, role: true },
  });
  user = { sub: owner.id, email: owner.email, role: owner.role, sid: 'test-session', typ: 'access' };

  const shelf = await prisma.shelf.create({
    data: { name: 'Gallery shelf', ownerId: owner.id, personal: true },
    select: { id: true },
  });
  shelfId = shelf.id;
}, 180_000);

beforeEach(async () => {
  // A rescan visits the whole shelf, including originals from derivative tests.
  await prisma.media.deleteMany({ where: { shelfId } });
  await prisma.album.deleteMany({ where: { shelfId } });
  await rm(join(tempDir, 'storage', shelfId), { recursive: true, force: true });
});

it('keeps content versions through metadata edits and refreshes the right derivatives on a same-size rescan', async () => {
  const directory = join(tempDir, 'storage', shelfId);
  await mkdir(directory, { recursive: true });
  const write = async (name: string, data: Buffer | string) => {
    const path = join(directory, name);
    await writeFile(path, data);
    await utimes(path, 1234567890, 1234567890);
  };
  const original = async (background: string) => {
    const jpeg = await sharp({ create: { width: 40, height: 40, channels: 3, background } })
      .jpeg()
      .toBuffer();
    await write('next.jpg', Buffer.concat([jpeg], 1024));
    await rename(join(directory, 'next.jpg'), join(directory, 'version.jpg'));
  };
  const scan = async () => {
    gallery.scan(user.sub);
    await vi.waitFor(() => expect(gallery.getScanStatus()).toMatchObject({ status: 'completed', failures: [] }), {
      timeout: 10000,
    });
    const { items } = await gallery.findAll({}, user);
    return items.find((item) => item.name === 'version.jpg')!;
  };
  await original('red');
  await write('version.xmp', 'first');
  const inspect = fs.lstat;
  let pending = 0;
  let peak = 0;
  using lookups = vi.spyOn(fs, 'lstat').mockImplementation((path, options) => {
    const result = inspect(path, options);
    if (dirname(String(path)) !== directory) return result;
    peak = Math.max(peak, ++pending);
    return result.finally(() => pending--);
  });
  const initial = await scan();
  lookups.mockRestore();
  expect(peak).toBe(2);
  expect(gallery.getScanStatus()).toMatchObject({ imageFiles: 1, sidecarFiles: 1 });
  expect(initial.contentVersion).toBeTruthy();
  expect(initial.thumbnailVersion).toBeTruthy();
  const album = await createAlbum({ name: 'Versions' });
  await prisma.media.update({ where: { id: initial.id }, data: { albums: { connect: { id: album.id } } } });
  await mediaService.changeCaptureDate({ photoIds: [initial.id], capturedAt: '2021-10-10T00:00:00Z' }, user);
  const moved = await scan();
  expect(moved.version).not.toBe(initial.version);
  expect(moved.contentVersion).toBe(initial.contentVersion);
  expect(moved.thumbnailVersion).toBe(initial.thumbnailVersion);
  await write('version.xmp', 'other');
  const companion = await scan();
  expect(companion.version).not.toBe(moved.version);
  expect(companion.contentVersion).not.toBe(initial.contentVersion);
  expect(companion.thumbnailVersion).toBe(initial.thumbnailVersion);
  await original('blue');
  const changed = await scan();
  expect(changed.id).toBe(initial.id);
  expect(changed.contentVersion).not.toBe(companion.contentVersion);
  expect(changed.thumbnailVersion).not.toBe(initial.thumbnailVersion);
  expect(changed.thumbHash).not.toBe(initial.thumbHash);
  expect(await scan()).toMatchObject({ version: changed.version, contentVersion: changed.contentVersion });
  await rm(join(directory, 'version.jpg'));
  await scan();
  const promoted = await mediaService.findOne(initial.id, user);
  expect(promoted).toMatchObject({ name: 'version.xmp', incomplete: true, displayable: false });
  await scan();
  expect((await mediaService.findOne(initial.id, user)).version).toBe(promoted.version);
}, 30000);

it('retains a manual date across incremental EXIF reads and checks component access on each request', async () => {
  const bytes = await sharp({ create: { width: 12, height: 10, channels: 3, background: 'orange' } })
    .withExif({ IFD2: { DateTimeOriginal: '2022:03:04 15:00:00' } })
    .jpeg()
    .toBuffer();
  const { media, filePath } = await indexFile('manual-date.jpg', bytes);
  const file = media.files[0];
  const capturedAt = '2019-06-07T08:09:10.000Z';
  await mediaService.changeCaptureDate({ photoIds: [media.id], capturedAt }, user);
  await mediaService.indexScannedFile({
    existingFileId: file.id,
    ownerId: user.sub,
    shelfId,
    filePath,
    originalName: file.originalName,
    stemKey: media.stemKey,
    hash: file.hash,
    size: bytes.length,
    modifiedAt: new Date(),
  });
  expect((await mediaService.findInfo(media.id, user)).capturedAt).toEqual(new Date(capturedAt));
  expect(await readFile(filePath)).toEqual(bytes);

  const reader = await createReader('component-reader@example.test');
  await expect(mediaService.createViewerToken(media.id, reader, file.id)).resolves.toHaveProperty('token');
  await prisma.shelfMember.deleteMany({ where: { shelfId, userId: reader.sub } });
  await expect(mediaService.createViewerToken(media.id, reader, file.id)).rejects.toMatchObject({ status: 401 });
});

describe('automatic album covers', () => {
  it('finds an old cover without probing membership for every newer photo on the shelf', async () => {
    const small = await createAlbum({ name: 'Oldest photos' });
    const large = await createAlbum({ name: 'All photos' });
    await prisma.$executeRaw`
      INSERT INTO "Media" (id, path, hash, "stemKey", "ownerId", "shelfId", "capturedAt", "updatedAt", "thumbnailPath")
      SELECT 'cover-' || n, n, n, n, ${user.sub}, ${shelfId}, timestamp '2020-01-01' + n * interval '1 minute', now(), n
      FROM generate_series(1, 12000) n`;
    await prisma.$executeRaw`
      INSERT INTO "_AlbumToMedia" ("A", "B")
      SELECT ${large.id}, id FROM "Media" WHERE "shelfId" = ${shelfId}
      UNION ALL SELECT ${small.id}, 'cover-' || n FROM generate_series(1, 10) n`;
    await prisma.$executeRaw`ANALYZE "Media"`;
    await prisma.$executeRaw`ANALYZE "_AlbumToMedia"`;
    const membershipScans = async () => {
      await prisma.$executeRaw`SELECT pg_stat_force_next_flush()`;
      const [row] = await prisma.$queryRaw<{ scans: number }[]>`
        SELECT (idx_scan + seq_scan)::int AS scans FROM pg_stat_user_tables WHERE relname = '_AlbumToMedia'`;
      return row.scans;
    };
    const before = await membershipScans();
    const covers = await findCovers(null);
    expect(covers.get(small.id)).toBe(coverThumbnailPath('cover-10'));
    expect(covers.get(large.id)).toBe(coverThumbnailPath('cover-12000'));
    const scans = (await membershipScans()) - before;
    expect(scans).toBeGreaterThan(0);
    expect(scans).toBeLessThan(100);
  });

  it('updates dates and covers up the album tree and offsets each selected item once', async () => {
    const parent = await createAlbum({ name: 'Date corrections' });
    const child = await createAlbum({ name: 'Trip', parentId: parent.id });
    const a = await createMedia({ albumId: child.id, capturedAt: '2021-01-01T00:00:00Z' });
    const b = await createMedia({ albumId: child.id, capturedAt: '2022-01-01T00:00:00Z' });
    const deleted = await createMedia({
      albumId: child.id,
      capturedAt: '2023-01-01T00:00:00Z',
      deletedAt: '2024-01-01T00:00:00Z',
    });
    const reader = await createReader('date-reader@example.test');
    const change = { photoIds: [a.id], capturedAt: '2023-01-01T00:00:00.123Z' };
    await expect(mediaService.changeCaptureDate(change, reader)).rejects.toMatchObject({ status: 403 });
    await prisma.shelfMember.updateMany({ where: { userId: reader.sub, shelfId }, data: { access: 'edit' } });
    expect((await findCovers(null)).get(parent.id)).toBe(coverThumbnailPath(b.id));
    await mediaService.changeCaptureDate(change, reader);
    expect((await findCovers(parent.id)).get(child.id)).toBe(coverThumbnailPath(a.id));
    expect((await findCovers(null)).get(parent.id)).toBe(coverThumbnailPath(a.id));
    await expect(
      mediaService.changeCaptureDate({ photoIds: [a.id, deleted.id], offsetMinutes: 45 }, reader)
    ).rejects.toMatchObject({ status: 400 });
    expect(await mediaService.changeCaptureDate({ photoIds: [a.id, b.id, a.id], offsetMinutes: -90 }, reader)).toEqual({
      count: 2,
    });
    const newest = new Date('2022-12-31T22:30:00.123Z');
    expect((await mediaService.findOne(a.id, user)).capturedAt).toEqual(newest);
    expect((await mediaService.findOne(b.id, user)).capturedAt).toEqual(new Date('2021-12-31T22:30:00Z'));
    expect(await prisma.album.count({ where: { id: { in: [parent.id, child.id] }, capturedAt: newest } })).toBe(2);

    const sibling = await createAlbum({ name: 'Other trip', parentId: parent.id });
    const date = '2022-05-01T00:00:00Z';
    const other = await createMedia({ albumId: sibling.id, capturedAt: date });
    await mediaService.changeCaptureDate({ photoIds: [other.id], capturedAt: date }, reader);
    await prisma.album.update({ where: { id: parent.id }, data: { media: { connect: { id: b.id } } } });
    await mediaService.changeCaptureDate({ photoIds: [a.id, b.id], capturedAt: '2021-01-01T00:00:00Z' }, reader);
    expect((await prisma.album.findUniqueOrThrow({ where: { id: parent.id } })).capturedAt).toEqual(new Date(date));
  });

  it('prefers the newest eligible direct photo over newer ineligible and descendant photos', async () => {
    const album = await createAlbum({ name: 'direct' });
    const child = await createAlbum({ name: 'newer-child', parentId: album.id });
    await createMedia({ albumId: album.id, capturedAt: '2024-01-01T00:00:00Z' });
    const newest = await createMedia({ albumId: album.id, capturedAt: '2024-06-01T00:00:00Z' });
    await createMedia({ albumId: album.id, capturedAt: '2024-12-01T00:00:00Z', thumbnail: false });
    await createMedia({
      albumId: album.id,
      capturedAt: '2024-12-02T00:00:00Z',
      deletedAt: '2025-01-01T00:00:00Z',
    });
    await createMedia({ albumId: child.id, capturedAt: '2025-01-01T00:00:00Z' });

    const covers = await findCovers(null);
    expect(covers.get(album.id)).toBe(coverThumbnailPath(newest.id));
  });

  it('falls back to the newest eligible photo in active descendants, ignoring trashed branches', async () => {
    const parent = await createAlbum({ name: 'parent' });
    const child = await createAlbum({ name: 'child', parentId: parent.id });
    const grandchild = await createAlbum({ name: 'grandchild', parentId: child.id });
    const trashedChild = await createAlbum({
      name: 'trashed-child',
      parentId: parent.id,
      deletedAt: '2025-01-01T00:00:00Z',
    });

    await createMedia({ albumId: grandchild.id, capturedAt: '2024-09-01T00:00:00Z', thumbnail: false });
    await createMedia({ albumId: trashedChild.id, capturedAt: '2025-06-01T00:00:00Z' });
    const empty = await findCovers(null);
    expect(empty.has(parent.id)).toBe(true);
    expect(empty.get(parent.id)).toBeUndefined();

    await createMedia({ albumId: grandchild.id, capturedAt: '2024-03-01T00:00:00Z' });
    const newest = await createMedia({ albumId: grandchild.id, capturedAt: '2024-05-01T00:00:00Z' });
    expect((await findCovers(null)).get(parent.id)).toBe(coverThumbnailPath(newest.id));
    expect((await findCovers(parent.id)).get(child.id)).toBe(coverThumbnailPath(newest.id));
  });

  it('breaks capture-date ties deterministically across requests', async () => {
    const album = await createAlbum({ name: 'ties' });
    const sharedDates = { capturedAt: '2024-04-01T00:00:00Z', createdAt: '2024-04-02T00:00:00Z' };
    await createMedia({ albumId: album.id, id: 'tie-a', ...sharedDates });
    await createMedia({ albumId: album.id, id: 'tie-b', ...sharedDates });

    const first = await findCovers(null);
    const second = await findCovers(null);
    // capturedAt and createdAt are equal, so the highest ID wins, stable across requests.
    expect(first.get(album.id)).toBe(coverThumbnailPath('tie-b'));
    expect(second.get(album.id)).toBe(coverThumbnailPath('tie-b'));
  });
});

describe('media info', () => {
  it('omits invalid EXIF numbers before JSON can turn them into null', async () => {
    const image = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
      .jpeg()
      .withExif({
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '0/0 0/0 0/0',
          GPSLongitudeRef: 'E',
          GPSLongitude: '0/1 0/1 0/1',
        },
      })
      .toBuffer();
    const { media } = await indexFile('invalid-gps.jpg', image);
    const { files } = await mediaService.findInfo(media.id, user);
    expect(files[0]?.longitude).toBe(0);
    expect(files[0]?.latitude).toBeUndefined();
  });
});

describe('media derivative indexing', () => {
  it('keeps a video displayable when ffmpeg cannot produce derivatives', async () => {
    const { media } = await indexFile('clip.MOV', Buffer.from('not a real video'));

    expect(media.thumbnailPath).toBeNull();
    expect(media.metadata).toMatchObject({ mediaType: 'video' });
    expect(media.files[0]).toMatchObject({ displayable: true });
    expect((await mediaService.findOne(media.id, user)).displayable).toBe(true);
    await expect(access(derivativePath('previews', media.capturedAt, media.hash))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await prisma.media.update({
      where: { id: media.id },
      data: { metadata: { mediaType: 'video', duration: 8.5, width: 1920, height: 1080 } },
    });
    expect((await mediaService.findOne(media.id, user)).duration).toBe(8.5);
  });

  it('generates displayable derivatives for HEIF-family content supported by Sharp', async () => {
    const content = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 50, g: 130, b: 210 } },
    })
      .avif({ quality: 70 })
      .toBuffer();
    const { media, filePath } = await indexFile('phone-photo.heic', content);
    expect(media.thumbnailPath).not.toBeNull();
    expect(media.files[0]).toMatchObject({ displayable: true });
    expect(await readFile(filePath)).toEqual(content);

    const metadata = (kind: 'thumbnails' | 'previews') =>
      sharp(derivativePath(kind, media.capturedAt, media.hash)).metadata();
    expect(await metadata('thumbnails')).toMatchObject({ format: 'jpeg', width: 300, height: 225 });
    expect(await metadata('previews')).toMatchObject({ format: 'jpeg', width: 640, height: 480 });
  });
});
