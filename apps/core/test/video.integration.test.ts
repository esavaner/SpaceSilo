import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDir = dirname(fileURLToPath(import.meta.url));
const sharedDir = resolve(testDir, '../../shared');
const buildDir = resolve(testDir, '../build');

let container: StartedPostgreSqlContainer | undefined;
let app: INestApplication | undefined;
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let mediaService: import('../src/services/media.service').MediaService | undefined;
let tempDir: string | undefined;
let ownerId: string;
let groupId: string;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-video-'));
  container = await new PostgreSqlContainer('postgres:16')
    .withDatabase('spacesilo_video_test')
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
  const { MediaService }: typeof import('../src/services/media.service') = await import(
    join(buildDir, 'services/media.service.js')
  );
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.init();
  prisma = app.get(PrismaService);
  mediaService = app.get(MediaService);

  const owner = await prisma!.user.create({
    data: { email: 'video-owner@example.test', name: 'Video Owner', password: 'irrelevant-hash', role: 'owner' },
    select: { id: true },
  });
  const group = await prisma!.group.create({
    data: { name: 'Videos', ownerId: owner.id, personal: true },
    select: { id: true },
  });
  ownerId = owner.id;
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
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }
}, 60_000);

describe('media derivative indexing', () => {
  it('keeps a video displayable when ffmpeg cannot produce derivatives', async () => {
    if (!prisma || !mediaService || !tempDir) throw new Error('Test services were not initialized');
    const content = Buffer.from('not a real video');
    const groupPath = join(tempDir, 'storage', groupId);
    const filePath = join(groupPath, 'clip.mp4');
    await mkdir(groupPath, { recursive: true });
    await writeFile(filePath, content);

    const indexed = await mediaService.indexScannedFile({
      ownerId,
      groupId,
      filePath,
      originalName: 'clip.mp4',
      stemKey: 'clip',
      hash: createHash('sha256').update(content).digest('hex'),
      size: content.length,
      modifiedAt: new Date(),
    });

    expect(indexed).toHaveProperty('duplicate', false);
    const media = await prisma.media.findUniqueOrThrow({
      where: { groupId_stemKey: { groupId, stemKey: 'clip' } },
      include: {
        group: { select: { id: true, name: true } },
        files: true,
        _count: { select: { files: true } },
      },
    });

    expect(media.thumbnailPath).toBeNull();
    expect(media.metadata).toMatchObject({ mediaType: 'video' });
    expect(media.files[0]).toMatchObject({ displayable: true });
    expect(mediaService.toGalleryImageResponse(media).displayable).toBe(true);

    const previewPath = join(
      tempDir,
      'appdata',
      'previews',
      groupId,
      String(media.capturedAt.getUTCFullYear()),
      String(media.capturedAt.getUTCMonth() + 1).padStart(2, '0'),
      `${media.hash.slice(0, 16)}.jpg`
    );
    await expect(access(previewPath)).rejects.toMatchObject({ code: 'ENOENT' });

    await prisma.media.update({
      where: { id: media.id },
      data: { metadata: { mediaType: 'video', duration: 8.5, width: 1920, height: 1080 } },
    });

    expect(
      mediaService.toGalleryImageResponse({
        ...media,
        metadata: { mediaType: 'video', duration: 8.5, width: 1920, height: 1080 },
      })
    ).toMatchObject({
      displayable: true,
      duration: 8.5,
    });
  });

  it('generates displayable derivatives for HEIF-family content supported by Sharp', async () => {
    if (!prisma || !mediaService || !tempDir) throw new Error('Test services were not initialized');
    const content = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 50, g: 130, b: 210 } },
    })
      .avif({ quality: 70 })
      .toBuffer();
    const groupPath = join(tempDir, 'storage', groupId);
    const filePath = join(groupPath, 'phone-photo.heic');
    await writeFile(filePath, content);

    const indexed = await mediaService.indexScannedFile({
      ownerId,
      groupId,
      filePath,
      originalName: 'phone-photo.heic',
      stemKey: 'phone-photo',
      hash: createHash('sha256').update(content).digest('hex'),
      size: content.length,
      modifiedAt: new Date(),
    });

    expect(indexed).toHaveProperty('duplicate', false);
    const media = await prisma.media.findUniqueOrThrow({
      where: { groupId_stemKey: { groupId, stemKey: 'phone-photo' } },
      include: { files: true },
    });
    expect(media.thumbnailPath).not.toBeNull();
    expect(media.files[0]).toMatchObject({ displayable: true });
    expect(content.equals(await readFile(filePath))).toBe(true);

    const year = String(media.capturedAt.getUTCFullYear());
    const month = String(media.capturedAt.getUTCMonth() + 1).padStart(2, '0');
    const name = `${media.hash.slice(0, 16)}.jpg`;
    await expect(access(join(tempDir, 'appdata', 'thumbnails', groupId, year, month, name))).resolves.toBeUndefined();
    await expect(access(join(tempDir, 'appdata', 'previews', groupId, year, month, name))).resolves.toBeUndefined();
  });
});
