import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDir = dirname(fileURLToPath(import.meta.url));
const sharedDir = resolve(testDir, '../../shared');
const buildDir = resolve(testDir, '../build');

let container: StartedPostgreSqlContainer | undefined;
let app: INestApplication | undefined;
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let deviceMedia: import('../src/services/device-media.service').DeviceMediaService | undefined;
let tempDir: string | undefined;
let baseUrl: string;
let token: string;
let userId: string;
let personalGroupId: string;
let assetCounter = 0;

const jsonHeaders = { 'Content-Type': 'application/json' };
const hash = (content: string) => createHash('sha256').update(content).digest('hex');

function manifestFor(main: string, pairedVideo?: string) {
  return [
    { role: 'main', sha256: hash(main) },
    ...(pairedVideo === undefined ? [] : [{ role: 'paired-video', sha256: hash(pairedVideo) }]),
  ];
}

async function requestCheck(assets: unknown[], installationId = 'device-installation') {
  return fetch(`${baseUrl}/api/gallery/device-media/check`, {
    method: 'POST',
    headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ installationId, assets }),
  });
}

async function createMedia({
  groupId = personalGroupId,
  ownerId = userId,
  main,
  pairedVideo,
  deletedAt,
}: {
  groupId?: string;
  ownerId?: string;
  main: string;
  pairedVideo?: string;
  deletedAt?: Date;
}) {
  if (!prisma || !tempDir) throw new Error('Test services were not initialized');
  assetCounter += 1;
  const stem = `device-${assetCounter}`;
  const files = [
    { name: `${stem}.jpg`, content: main, role: 'main', displayable: true },
    ...(pairedVideo === undefined
      ? []
      : [{ name: `${stem}.mov`, content: pairedVideo, role: 'paired-video', displayable: true }]),
  ];
  for (const file of files) {
    const filePath = join(tempDir, 'storage', groupId, file.name);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content);
  }
  const [primary] = files;
  return prisma.media.create({
    data: {
      url: '',
      path: `${groupId}/${primary.name}`,
      hash: hash(primary.content),
      stemKey: stem,
      ownerId,
      groupId,
      ...(deletedAt ? { deletedAt } : {}),
      files: {
        create: files.map((file) => ({
          originalName: file.name,
          path: `${groupId}/${file.name}`,
          hash: hash(file.content),
          size: Buffer.byteLength(file.content),
          role: file.role,
          displayable: file.displayable,
        })),
      },
    },
    include: { files: true },
  });
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-device-media-'));
  container = await new PostgreSqlContainer('postgres:16')
    .withDatabase('spacesilo_device_media_test')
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
  const { configureApp }: typeof import('../src/common/configure-app') = await import(
    join(buildDir, 'common/configure-app.js')
  );
  const { PrismaService }: typeof import('../src/common/prisma.service') = await import(
    join(buildDir, 'common/prisma.service.js')
  );
  const { DeviceMediaService }: typeof import('../src/services/device-media.service') = await import(
    join(buildDir, 'services/device-media.service.js')
  );
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  prisma = app.get(PrismaService);
  deviceMedia = app.get(DeviceMediaService);
  if (!prisma) throw new Error('Prisma service was not initialized');

  const user = await prisma.user.create({
    data: { email: 'device-user@example.test', password: 'irrelevant', role: 'user', name: 'Device User' },
    select: { id: true, email: true, role: true },
  });
  userId = user.id;
  const group = await prisma.group.create({
    data: { name: 'Personal', ownerId: userId, personal: true },
    select: { id: true },
  });
  personalGroupId = group.id;
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: 'not-used',
      expiresAt: new Date(Date.now() + 60_000),
    },
    select: { id: true },
  });
  token = app.get(JwtService).sign({
    sub: userId,
    email: user.email,
    role: user.role,
    sid: session.id,
    typ: 'access',
  });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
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
      vi.unstubAllEnvs();
    }
  }
}, 60_000);

describe('device media backup checks', () => {
  it('bounds batches and only matches complete manifests in the personal group without a receipt', async () => {
    const main = 'shared main bytes';
    const companion = 'shared companion bytes';
    await createMedia({ main, pairedVideo: companion });
    const other = await prisma!.user.create({
      data: { email: 'other-shared@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const shared = await prisma!.group.create({
      data: {
        name: 'Readable shared group',
        ownerId: other.id,
        members: { create: { userId, access: 'read' } },
      },
      select: { id: true },
    });
    await createMedia({ groupId: shared.id, ownerId: other.id, main: 'shared-only', pairedVideo: 'shared-only-pair' });

    const exact = await requestCheck([
      { sourceId: 'camera', assetId: 'exact', components: manifestFor(main, companion) },
    ]);
    expect(exact.status).toBe(201);
    expect(await exact.json()).toMatchObject({
      personalGroupId,
      results: [{ status: 'on-server', verifiedComponents: 2, requiredComponents: 2 }],
    });

    const partial = await requestCheck([
      { sourceId: 'camera', assetId: 'partial', components: manifestFor(main, 'different companion') },
    ]);
    expect(await partial.json()).toMatchObject({
      results: [{ status: 'partially-backed-up', verifiedComponents: 1, requiredComponents: 2 }],
    });

    const unrelated = await requestCheck([
      {
        sourceId: 'camera',
        assetId: 'shared-only',
        components: manifestFor('shared-only', 'shared-only-pair'),
      },
    ]);
    expect(await unrelated.json()).toMatchObject({ results: [{ status: 'local-only', verifiedComponents: 0 }] });

    const tooMany = await requestCheck(
      Array.from({ length: 101 }, (_, index) => ({
        sourceId: 'camera',
        assetId: String(index),
        components: manifestFor(`asset-${index}`),
      }))
    );
    expect(tooMany.status).toBe(400);
  });

  it('verifies moved media only through an accessible account receipt without exposing a group', async () => {
    const movedOwner = await prisma!.user.create({
      data: { email: 'moved-owner@example.test', password: 'irrelevant', role: 'user' },
      select: { id: true },
    });
    const movedGroup = await prisma!.group.create({
      data: { name: 'Inaccessible destination', ownerId: movedOwner.id },
      select: { id: true },
    });
    const moved = await createMedia({ groupId: movedGroup.id, ownerId: movedOwner.id, main: 'moved bytes' });
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'old-installation',
      sourceId: 'camera',
      assetId: 'moved',
      manifest: manifestFor('moved bytes'),
      mediaId: moved.id,
    });

    const inaccessible = await requestCheck([
      { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') },
    ]);
    const inaccessibleBody = await inaccessible.json();
    expect(inaccessibleBody).toMatchObject({ results: [{ status: 'unknown' }] });
    expect(JSON.stringify(inaccessibleBody)).not.toContain(movedGroup.id);
    expect(JSON.stringify(inaccessibleBody)).not.toContain(moved.path);

    await prisma!.groupMember.create({ data: { groupId: movedGroup.id, userId, access: 'read' } });
    const accessible = await requestCheck([
      { sourceId: 'reinstall', assetId: 'same-content', components: manifestFor('moved bytes') },
    ]);
    expect(await accessible.json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: moved.id }],
    });
  });

  it('preserves receipt lifecycle through Trash, purge, and recreated index rows', async () => {
    const main = 'trash and purge';
    const media = await createMedia({ main });
    const manifest = manifestFor(main);
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'device',
      sourceId: 'camera',
      assetId: 'lifecycle',
      manifest,
      mediaId: media.id,
    });
    const trash = await fetch(`${baseUrl}/api/gallery/photo/trash`, {
      method: 'PATCH',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [media.id] }),
    });
    expect(trash.status).toBe(200);
    expect(
      await requestCheck([{ sourceId: 'camera', assetId: 'lifecycle', components: manifest }]).then((r) => r.json())
    ).toMatchObject({ results: [{ status: 'in-server-trash', receiptId: receipt.id }] });

    const purge = await fetch(`${baseUrl}/api/gallery/photo/permanent`, {
      method: 'DELETE',
      headers: { ...jsonHeaders, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ photoIds: [media.id] }),
    });
    expect(purge.status).toBe(200);
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      state: 'purged',
      mediaId: media.id,
    });
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBeGreaterThan(0);
    await expect(stat(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`))).rejects.toThrow();

    const recreated = await prisma!.media.create({
      data: {
        url: '',
        path: media.path,
        hash: media.hash,
        stemKey: `${media.stemKey}-recreated`,
        ownerId: userId,
        groupId: personalGroupId,
        files: {
          create: {
            originalName: `${media.stemKey}.jpg`,
            path: media.path,
            hash: media.hash,
            size: Buffer.byteLength(main),
            role: 'main',
            displayable: true,
            available: false,
          },
        },
      },
      select: { id: true },
    });
    expect(recreated.id).not.toBe(media.id);
    expect(
      await requestCheck([{ sourceId: 'new-install', assetId: 'same', components: manifest }]).then((r) => r.json())
    ).toMatchObject({ results: [{ status: 'deleted-on-server' }] });

    await expect(
      deviceMedia!.commitReceipt({
        userId,
        installationId: 'new-install',
        sourceId: 'camera',
        assetId: 'retry',
        manifest,
        mediaId: recreated.id,
      })
    ).rejects.toThrow();
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBeGreaterThan(0);

    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'new-install',
      sourceId: 'camera',
      assetId: 'retry',
      manifest,
      mediaId: recreated.id,
      allowDeletionOverride: true,
    });
    expect(await prisma!.deviceMediaDeletionMarker.count({ where: { userId } })).toBe(0);
    expect(await prisma!.deviceMediaReceipt.count({ where: { userId, state: 'active' } })).toBeGreaterThan(0);
  });

  it('keeps reset gaps Unknown and rebinds only a unique freshly verified manifest', async () => {
    const main = 'reset-safe bytes';
    const original = await createMedia({ main });
    const receipt = await deviceMedia!.commitReceipt({
      userId,
      installationId: 'reset-device',
      sourceId: 'camera',
      assetId: 'reset-safe',
      manifest: manifestFor(main),
      mediaId: original.id,
    });
    await prisma!.media.delete({ where: { id: original.id } });

    const gap = await requestCheck([{ sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) }]);
    expect(await gap.json()).toMatchObject({ results: [{ status: 'unknown' }] });

    const recreated = await prisma!.media.create({
      data: {
        url: '',
        path: original.path,
        hash: original.hash,
        stemKey: `${original.stemKey}-recreated`,
        ownerId: userId,
        groupId: personalGroupId,
        files: {
          create: {
            originalName: `${original.stemKey}.jpg`,
            path: original.path,
            hash: original.hash,
            size: Buffer.byteLength(main),
            role: 'main',
            displayable: true,
          },
        },
      },
      select: { id: true },
    });
    const rebound = await requestCheck([{ sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) }]);
    expect(await rebound.json()).toMatchObject({ results: [{ status: 'on-server', mediaId: recreated.id }] });
    expect(await prisma!.deviceMediaReceipt.findUnique({ where: { id: receipt.id } })).toMatchObject({
      mediaId: recreated.id,
    });

    await prisma!.deviceMediaReceipt.update({
      where: { id: receipt.id },
      data: { mediaId: 'missing-index-id' },
    });
    await createMedia({ main });
    const ambiguous = await requestCheck([
      { sourceId: 'camera', assetId: 'reset-safe', components: manifestFor(main) },
    ]);
    expect(await ambiguous.json()).toMatchObject({ results: [{ status: 'unknown' }] });
  });

  it('does not trust an old receipt when reused server IDs contain changed bytes', async () => {
    const main = 'same length old';
    const replacement = 'same length new';
    expect(Buffer.byteLength(main)).toBe(Buffer.byteLength(replacement));
    const media = await createMedia({ main });
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'changed-device',
      sourceId: 'camera',
      assetId: 'changed',
      manifest: manifestFor(main),
      mediaId: media.id,
    });
    await writeFile(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`), replacement);

    const checked = await requestCheck([{ sourceId: 'camera', assetId: 'changed', components: manifestFor(main) }]);
    expect(await checked.json()).toMatchObject({
      results: [{ status: 'unknown', verifiedComponents: 0 }],
    });
  });

  it('reuses one verified physical manifest across duplicate source observations and installations', async () => {
    const main = 'one physical copy';
    const media = await createMedia({ main });
    await deviceMedia!.commitReceipt({
      userId,
      installationId: 'first-installation',
      sourceId: 'camera',
      assetId: 'first-location',
      manifest: manifestFor(main),
      mediaId: media.id,
    });
    const checked = await requestCheck(
      [{ sourceId: 'downloads', assetId: 'second-location', components: manifestFor(main) }],
      'second-installation'
    );
    expect(await checked.json()).toMatchObject({
      results: [{ status: 'on-server', mediaId: media.id }],
    });
    expect(await readFile(join(tempDir!, 'storage', personalGroupId, `${media.stemKey}.jpg`), 'utf8')).toBe(main);
  });
});
