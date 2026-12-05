import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '@repo/shared/server';

const testDir = dirname(fileURLToPath(import.meta.url));
const sharedDir = resolve(testDir, '../../shared');
const buildDir = resolve(testDir, '../build');

let container: StartedPostgreSqlContainer | undefined;
let app: INestApplication | undefined;
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let albumService: import('../src/services/album.service').AlbumService | undefined;
let tempDir: string | undefined;
let user: TokenPayload;
let groupId: string;

const coverThumbnailPath = (mediaId: string) => `/api/gallery/photo/${mediaId}/thumbnail`;

let mediaCounter = 0;

async function createMedia({
  albumIds,
  capturedAt,
  createdAt,
  deletedAt,
  id,
  thumbnail = true,
}: {
  albumIds: string[];
  capturedAt: string;
  createdAt?: string;
  deletedAt?: string;
  id?: string;
  thumbnail?: boolean;
}) {
  mediaCounter += 1;
  const name = `photo-${mediaCounter}`;

  return prisma!.media.create({
    data: {
      ...(id ? { id } : {}),
      url: `/api/gallery/photo/${name}`,
      path: `${name}.jpg`,
      thumbnailPath: thumbnail ? `thumbnails/${name}.jpg` : null,
      hash: `hash-${name}`,
      stemKey: name,
      capturedAt: new Date(capturedAt),
      ...(createdAt ? { createdAt: new Date(createdAt) } : {}),
      ...(deletedAt ? { deletedAt: new Date(deletedAt) } : {}),
      ownerId: user.sub,
      groupId,
      albums: { connect: albumIds.map((albumId) => ({ id: albumId })) },
    },
    select: { id: true },
  });
}

async function createAlbum({ name, parentId, deletedAt }: { name: string; parentId?: string; deletedAt?: string }) {
  return prisma!.album.create({
    data: {
      name,
      ownerId: user.sub,
      groupId,
      ...(parentId ? { parentId } : {}),
      ...(deletedAt ? { deletedAt: new Date(deletedAt) } : {}),
    },
    select: { id: true },
  });
}

async function findCovers(parentId: string | null) {
  const albums = await albumService!.findGalleryAlbums({ user, parentId, take: 50 });
  return new Map(
    albums.map((album) => {
      const item = albumService!.toGalleryItemResponse(album);
      return [item.id, item.thumbnailPath];
    })
  );
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-album-cover-'));

  container = await new PostgreSqlContainer('postgres:16')
    .withDatabase('spacesilo_album_cover_test')
    .withUsername('test')
    .withPassword('test')
    .start();
  vi.stubEnv('DATABASE_URL', container.getConnectionUri());
  vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
  vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
  vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
  vi.stubEnv('JWT_SECRET', 'test-jwt-secret-that-is-at-least-32-chars');

  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: sharedDir,
    env: process.env,
    stdio: 'inherit',
  });

  const { AppModule }: typeof import('../src/app.module') = await import(join(buildDir, 'app.module.js'));
  const { PrismaService }: typeof import('../src/common/prisma.service') = await import(
    join(buildDir, 'common/prisma.service.js')
  );
  const { AlbumService }: typeof import('../src/services/album.service') = await import(
    join(buildDir, 'services/album.service.js')
  );
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.init();
  prisma = app.get(PrismaService);
  albumService = app.get(AlbumService);

  const owner = await prisma!.user.create({
    data: { email: 'cover-owner@example.test', name: 'Cover Owner', password: 'irrelevant-hash', role: 'owner' },
    select: { id: true, email: true, role: true },
  });
  user = { sub: owner.id, email: owner.email, role: owner.role, sid: 'test-session', typ: 'access' };

  const group = await prisma!.group.create({
    data: { name: 'Cover group', ownerId: owner.id, personal: true },
    select: { id: true },
  });
  groupId = group.id;
}, 180_000);

afterAll(async () => {
  try {
    await app?.close();
    await prisma?.$disconnect();
  } finally {
    try {
      await container?.stop();
    } finally {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  }
});

describe('automatic album covers', () => {
  it('uses the newest eligible direct photo and skips ineligible newer photos', async () => {
    const album = await createAlbum({ name: 'direct' });
    const older = await createMedia({ albumIds: [album.id], capturedAt: '2024-01-01T00:00:00Z' });
    const newest = await createMedia({ albumIds: [album.id], capturedAt: '2024-06-01T00:00:00Z' });
    // Newer but ineligible photos must not block the cover: no thumbnail, or trashed.
    await createMedia({ albumIds: [album.id], capturedAt: '2024-12-01T00:00:00Z', thumbnail: false });
    await createMedia({
      albumIds: [album.id],
      capturedAt: '2024-12-02T00:00:00Z',
      deletedAt: '2025-01-01T00:00:00Z',
    });

    const covers = await findCovers(null);
    expect(covers.get(album.id)).toBe(coverThumbnailPath(newest.id));
    expect(covers.get(album.id)).not.toBe(coverThumbnailPath(older.id));
  });

  it('keeps the direct cover even when a descendant album has a newer photo', async () => {
    const album = await createAlbum({ name: 'direct-beats-descendant' });
    const child = await createAlbum({ name: 'newer-child', parentId: album.id });
    const direct = await createMedia({ albumIds: [album.id], capturedAt: '2024-01-01T00:00:00Z' });
    await createMedia({ albumIds: [child.id], capturedAt: '2025-01-01T00:00:00Z' });

    const covers = await findCovers(null);
    expect(covers.get(album.id)).toBe(coverThumbnailPath(direct.id));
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

    const olderGrandchildPhoto = await createMedia({
      albumIds: [grandchild.id],
      capturedAt: '2024-03-01T00:00:00Z',
    });
    const newestGrandchildPhoto = await createMedia({
      albumIds: [grandchild.id],
      capturedAt: '2024-05-01T00:00:00Z',
    });
    // Newer photos that are ineligible or live in a trashed descendant must not win.
    await createMedia({ albumIds: [grandchild.id], capturedAt: '2024-09-01T00:00:00Z', thumbnail: false });
    await createMedia({ albumIds: [trashedChild.id], capturedAt: '2025-06-01T00:00:00Z' });

    const rootCovers = await findCovers(null);
    expect(rootCovers.get(parent.id)).toBe(coverThumbnailPath(newestGrandchildPhoto.id));
    expect(rootCovers.get(parent.id)).not.toBe(coverThumbnailPath(olderGrandchildPhoto.id));

    const childCovers = await findCovers(parent.id);
    expect(childCovers.get(child.id)).toBe(coverThumbnailPath(newestGrandchildPhoto.id));
  });

  it('breaks capture-date ties deterministically across requests', async () => {
    const album = await createAlbum({ name: 'ties' });
    const sharedDates = { capturedAt: '2024-04-01T00:00:00Z', createdAt: '2024-04-02T00:00:00Z' };
    await createMedia({ albumIds: [album.id], id: 'tie-a', ...sharedDates });
    await createMedia({ albumIds: [album.id], id: 'tie-b', ...sharedDates });

    const first = await findCovers(null);
    const second = await findCovers(null);
    // capturedAt and createdAt are equal, so the highest ID wins, stable across requests.
    expect(first.get(album.id)).toBe(coverThumbnailPath('tie-b'));
    expect(second.get(album.id)).toBe(coverThumbnailPath('tie-b'));
  });

  it('leaves albums without any eligible photo uncovered', async () => {
    const album = await createAlbum({ name: 'empty' });
    const child = await createAlbum({ name: 'empty-child', parentId: album.id });
    await createMedia({ albumIds: [child.id], capturedAt: '2024-07-01T00:00:00Z', thumbnail: false });

    const covers = await findCovers(null);
    expect(covers.has(album.id)).toBe(true);
    expect(covers.get(album.id)).toBeUndefined();
  });
});
