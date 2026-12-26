import type { GalleryImagePageResponse, TokenPayload } from '@repo/shared/server';
import { beforeAll, expect, it } from 'vitest';
import { startCore, expectJson, expectStatus, httpRequest, importBuilt, setupOwner } from './core-fixture';

let prisma: import('../src/common/prisma.service').PrismaService;
let gallery: import('../src/services/gallery.service').GalleryService;
let api: string;
let token: string;
let owner: TokenPayload;
let shelfId: string;
const date = new Date('2024-01-02T03:04:05.123Z');

beforeAll(async () => {
  const fixture = await startCore();
  prisma = fixture.prisma;
  api = fixture.apiUrl;
  token = await setupOwner(api);
  const user = await prisma.user.findFirstOrThrow();
  owner = { sub: user.id, role: user.role, email: user.email, sid: 'test', typ: 'access' };
  shelfId = (await prisma.shelf.findFirstOrThrow()).id;
  const { GalleryService } = await importBuilt('services/gallery.service');
  gallery = fixture.app.get(GalleryService);
}, 180000);

const photo = (id: string, shelf = shelfId, capturedAt = date) =>
  prisma.media.create({
    data: {
      id,
      shelfId: shelf,
      ownerId: owner.sub,
      path: id,
      hash: id,
      stemKey: id,
      capturedAt,
      files: { create: { originalName: id, path: id, hash: id, size: 1, displayable: true } },
    },
  });
const page = async (params: Record<string, string>) => {
  return (await expectJson(
    200,
    httpRequest(api + '/gallery?' + new URLSearchParams(params), { token })
  )) as GalleryImagePageResponse;
};
const shelf = async (name: string) => (await prisma.shelf.create({ data: { name, ownerId: owner.sub } })).id;

it('seeks through tied mixed pages including empty albums and identical IDs, independent of creation order', async () => {
  await photo('z');
  await photo('a');
  await photo('B');
  await prisma.album.createMany({
    data: ['z', 'm', 'A'].map((id) => ({
      id,
      shelfId,
      ownerId: owner.sub,
      name: id,
      createdAt: date,
      capturedAt: id === 'm' ? date : null,
    })),
  });
  const result: string[] = [];
  let cursor: string | undefined;
  do {
    const next = await page({ viewMode: 'photos-and-albums', shelfIds: shelfId, take: '1', ...(cursor && { cursor }) });
    expect(next.items).toHaveLength(1);
    expect(next.hasMore).toBe(!!next.nextCursor);
    result.push(...next.items.map((row) => row.type + '-' + row.id));
    cursor = next.nextCursor;
    expect(result.length).toBeLessThanOrEqual(6);
  } while (cursor);
  expect(result).toEqual(['photo-z', 'album-z', 'album-m', 'photo-a', 'photo-B', 'album-A']);
  for (const query of ['cursor=bad', 'cursor=', 'cursor=999999999999999999:album:a', 'skip=1']) {
    await expectStatus(400, httpRequest(api + '/gallery?' + query, { token }));
  }
  expect(await expectJson(400, httpRequest(api + '/gallery?includeMainSizes=maybe', { token }))).toMatchObject({
    message: 'api.commonFieldMustBeBoolean',
  });
});

it('keeps the original position when a boundary changes and reconciles edits from the head', async () => {
  const id = await shelf('Edits');
  const request = { shelfIds: [id], take: 2 };
  for (const key of ['p1', 'p2', 'p3', 'p4']) await photo(key, id);
  const first = await gallery.findAll(request, owner);
  expect(first.items.map((item) => item.id)).toEqual(['p4', 'p3']);
  await photo('inserted', id, new Date(+date + 100));
  await prisma.media.update({ where: { id: 'p3' }, data: { capturedAt: new Date(+date - 100) } });
  await prisma.media.update({ where: { id: 'p1' }, data: { capturedAt: new Date(+date + 50) } });
  const second = await gallery.findAll({ ...request, cursor: first.nextCursor }, owner);
  expect(second.items.map((item) => item.id)).toEqual(['p2', 'p3']);
  const all: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await gallery.findAll({ ...request, cursor }, owner);
    all.push(...result.items.map((item) => item.id));
    cursor = result.nextCursor;
    expect(all.length).toBeLessThanOrEqual(5);
  } while (cursor);
  expect(all).toEqual(['inserted', 'p1', 'p4', 'p2', 'p3']);
});

it('rechecks access, membership, excluded shelves, pending IDs and Trash on every request', async () => {
  const first = await shelf('First');
  const second = await shelf('Second');
  const member = await prisma.user.create({ data: { name: 'Reader', email: 'r@example.test', password: 'unused' } });
  const reader = { ...owner, sub: member.id, role: member.role };
  await prisma.shelfMember.create({ data: { shelfId: first, userId: reader.sub, access: 'read' } });
  await photo('a1', first);
  await photo('a2', first);
  await photo('b1', second);
  await photo('b2', second);
  const scope = { shelfIds: [first, second], take: 1 };
  const initial = await gallery.findAll(scope, reader);
  expect(await gallery.timeline(scope, reader)).toEqual([
    { shelfId: first, type: 'photo', ids: expect.arrayContaining(['a1', 'a2']), dates: [+date, +date] },
  ]);
  expect(initial.items.map((row) => row.id)).toEqual(['a2']);
  expect(initial.hasMore).toBe(true);
  await prisma.shelfMember.deleteMany({ where: { userId: reader.sub } });
  expect(await gallery.timeline(scope, reader)).toEqual([]);
  expect(await gallery.findAll({ ...scope, cursor: initial.nextCursor }, reader)).toEqual({
    items: [],
    hasMore: false,
  });
  const filtered = await gallery.findAll({ ...scope, excludedShelfIds: [second], itemIds: ['a1', 'b2'] }, owner);
  expect(filtered.items.map((row) => row.id)).toEqual(['a1']);
  expect(filtered.hasMore).toBe(false);
  await prisma.media.updateMany({ where: { shelfId: first }, data: { deletedAt: date } });
  expect((await gallery.findAll({ shelfIds: [first] }, owner)).items).toEqual([]);
  expect(await gallery.timeline({ shelfIds: [first] }, owner)).toEqual([]);
});

it('distinguishes direct and descendant membership and respects nested album filters across pages', async () => {
  const shelfId = await shelf('Nested');
  const album = (id: string, parentId?: string) =>
    prisma.album.create({ data: { id, name: id, shelfId, parentId, ownerId: owner.sub, capturedAt: date } });
  await album('parent');
  await album('child', 'parent');
  await album('nested', 'child');
  for (const id of ['direct', 'both', 'descendant', 'loose', 'missing']) await photo(id, shelfId);
  await prisma.mediaFile.updateMany({ where: { mediaId: 'missing' }, data: { available: false } });
  await prisma.album.update({
    where: { id: 'parent' },
    data: { media: { connect: [{ id: 'direct' }, { id: 'both' }] } },
  });
  await prisma.album.update({
    where: { id: 'nested' },
    data: { media: { connect: [{ id: 'descendant' }, { id: 'both' }] } },
  });
  const request = { parentAlbumId: 'parent', viewMode: 'photos-and-albums' as const, take: 1 };
  expect(await gallery.timeline(request, owner)).toEqual(
    expect.arrayContaining([
      { shelfId, type: 'album', ids: ['child'], dates: [+date] },
      { shelfId, type: 'photo', ids: ['direct'], dates: [+date] },
    ])
  );
  expect(await gallery.timeline({ ...request, includeMainSizes: true }, owner)).toEqual(
    expect.arrayContaining([
      { shelfId, type: 'album', ids: ['child'], dates: [+date], mainSizes: [null] },
      { shelfId, type: 'photo', ids: ['direct'], dates: [+date], mainSizes: [1] },
    ])
  );
  const page = await gallery.findAll(request, owner);
  expect(page.items).toMatchObject([{ id: 'direct', parentAlbumId: 'parent' }]);
  const next = await gallery.findAll({ ...request, cursor: page.nextCursor }, owner);
  expect(next.items).toMatchObject([{ id: 'child', photoCount: 0, subalbumCount: 1 }]);
  expect(next.hasMore).toBe(false);
  const flat = await gallery.findAll({ parentAlbumId: 'parent' }, owner);
  expect(flat.items.map((row) => [row.id, row.parentAlbumId])).toEqual([
    ['direct', 'parent'],
    ['descendant', undefined],
    ['both', 'parent'],
  ]);
  const loose = await gallery.findAll({ shelfIds: [shelfId], viewMode: 'photos-not-in-albums-only' }, owner);
  expect(loose.items.map((row) => row.id)).toEqual(['loose']);
  expect((await gallery.findAll({ ...request, excludedShelfIds: [shelfId] }, owner)).items).toEqual([]);
  expect(await gallery.timeline({ ...request, excludedShelfIds: [shelfId] }, owner)).toEqual([]);
});

it('indexes dates across years and reads only the requested deep IDs in the selected shelves', async () => {
  const id = await shelf('Timeline');
  const old = new Date('2001-02-03T23:59:59.999Z');
  await photo('first', id);
  await photo('deep', id, old);
  await photo('private', await shelf('Excluded'), old);
  const [scope] = await expectJson(
    200,
    httpRequest(api + '/gallery/timeline?includeMainSizes=false&shelfIds=' + id, { token })
  );
  expect(Object.keys(scope).sort()).toEqual(['dates', 'ids', 'shelfId', 'type']);
  expect(scope.ids).toHaveLength(2);
  expect(scope.dates[scope.ids.indexOf('deep')]).toBe(+old);
  expect(scope.dates[scope.ids.indexOf('first')]).toBe(+date);
  await prisma.mediaFile.updateMany({ where: { mediaId: 'deep' }, data: { size: 5_000_000_000n } });
  await prisma.mediaFile.create({
    data: {
      mediaId: 'deep',
      originalName: 'side.xmp',
      path: 'side.xmp',
      hash: 'x',
      size: 10,
      role: 'sidecar:xmp',
      displayable: false,
    },
  });
  const [mixed] = await gallery.timeline({ shelfIds: [id], includeMainSizes: true }, owner);
  expect(mixed.mainSizes?.[mixed.ids.indexOf('first')]).toBe(1);
  expect(mixed.mainSizes?.[mixed.ids.indexOf('deep')]).toBe(5_000_000_000);
  const mixedPage = await page({ shelfIds: id, includeMainSizes: 'true', itemIds: 'deep' });
  expect(mixedPage.items[0].mainSize).toBe(5_000_000_000);
  // An image promoted over a sidecar can leave the old main role until the next scan.
  await prisma.mediaFile.updateMany({
    where: { mediaId: 'deep', path: 'side.xmp' },
    data: { role: 'main', size: 6_000_000_000n },
  });
  const [promoted] = await gallery.timeline({ shelfIds: [id], includeMainSizes: true, itemIds: ['deep'] }, owner);
  expect(promoted.mainSizes).toEqual([5_000_000_000]);
  expect((await page({ shelfIds: id, includeMainSizes: 'true', itemIds: 'deep' })).items[0].mainSize).toBe(
    5_000_000_000
  );
  const result = await page({ shelfIds: id, itemIds: 'deep', includeMainSizes: 'false' });
  expect(result.items[0].mainSize).toBeUndefined();
  expect(result.items.map((row) => row.id)).toEqual(['deep']);
  await prisma.mediaFile.updateMany({ where: { path: { in: ['first', 'deep'] } }, data: { available: false } });
  const query = { shelfIds: [id], includeMainSizes: true };
  expect(await gallery.timeline(query, owner)).toEqual([
    { shelfId: id, type: 'photo', ids: ['deep'], dates: [+old], mainSizes: [null] },
  ]);
  expect((await page({ shelfIds: id, includeMainSizes: 'true' })).items[0].mainSize).toBeUndefined();
  await prisma.media.update({ where: { id: 'first' }, data: { deletedAt: date } });
  const body = { section: 'photos', shelfIds: [id], skip: 0 };
  const trash = await expectJson(201, httpRequest(api + '/trash/page', { method: 'POST', token, body }));
  expect(trash.items).toMatchObject([{ id: 'first', gallery: { incomplete: true } }]);
});

it('seeks to deep mixed pages without walking the earlier rows in a crowded date tie', async () => {
  const id = await shelf('Benchmark');
  const query = { shelfIds: [id], viewMode: 'photos-and-albums' as const, take: 60 };
  await prisma.$executeRaw`
    INSERT INTO "Media" (id, path, hash, "stemKey", "ownerId", "shelfId", "capturedAt", "updatedAt")
    SELECT 'p' || n, n, n, n, ${owner.sub}, ${id}, ${date}, now() FROM generate_series(10000, 33999, 2) n`;
  await prisma.$executeRaw`
    INSERT INTO "MediaFile" (id, "mediaId", "originalName", path, hash, size, displayable)
    SELECT id, id, path, path, hash, 1, true FROM "Media" WHERE "shelfId" = ${id}`;
  await prisma.$executeRaw`
    INSERT INTO "Album" (id, name, "ownerId", "shelfId", "createdAt", "updatedAt")
    SELECT 'p' || n, n, ${owner.sub}, ${id}, ${date}, now() FROM generate_series(10001, 33999, 2) n`;
  await prisma.$executeRaw`
    INSERT INTO "Media" (id, path, hash, "stemKey", "ownerId", "shelfId", "capturedAt", "updatedAt", "thumbnailPath")
    SELECT 'cover-' || id, id, id, 'cover-' || id, ${owner.sub}, ${id}, ${new Date(+date - 1000)}, now(), id
      FROM "Album" WHERE "shelfId" = ${id}`;
  await prisma.$executeRaw`
    INSERT INTO "_AlbumToMedia" ("A", "B") SELECT id, 'cover-' || id FROM "Album" WHERE "shelfId" = ${id}`;
  await prisma.$executeRaw`ANALYZE "_AlbumToMedia"`;
  await prisma.$executeRaw`ANALYZE "Media"`;
  await prisma.$executeRaw`ANALYZE "MediaFile"`;
  await prisma.$executeRaw`ANALYZE "Album"`;
  // Count reads for the entire request, including album counts, covers and files.
  // Flush this fixture's local statistics before sampling the table counters.
  const reads = async () => {
    await prisma.$executeRaw`SELECT pg_stat_force_next_flush()`;
    const [stats] = await prisma.$queryRaw<{ total: number }[]>`
      SELECT sum(seq_tup_read + idx_tup_fetch)::int AS total FROM pg_stat_user_tables
      WHERE relname IN ('Media', 'Album', 'MediaFile', '_AlbumToMedia', 'MediaDerivative')`;
    return stats.total;
  };
  // p13000 ends page 350 of 400. Each pair of consecutive IDs is an album and a photo.
  for (const cursor of [undefined, `${+date}:photo:p13000`]) {
    const request = { ...query, cursor };
    const warmup = await gallery.findAll(request, owner);
    expect(warmup.items[0].id).toBe(cursor ? 'p12999' : 'p33999');
    expect(warmup.items[0].photoCount).toBe(1);
    expect(warmup.items[0].thumbnailPath).toContain('cover-');
    const before = await reads();
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const page = await gallery.findAll(request, owner);
      times.push(performance.now() - start);
      expect(page.items).toHaveLength(60);
    }
    const rows = ((await reads()) - before) / times.length;
    const medianMs = times.sort((a, b) => a - b)[3];
    console.log({ page: cursor ? 351 : 1, rows, medianMs });
    // Allow planner variation but catch a scan of even one of the 12,000-row tables.
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThan(1500);
  }

  // Catch a full file scan per photo when matching timeline IDs to their files.
  const before = await reads();
  const timeline = await gallery.timeline({ ...query, includeMainSizes: true }, owner);
  const photos = timeline.find((row) => row.type === 'photo')!;
  expect(photos.mainSizes).toHaveLength(12000);
  expect((await reads()) - before).toBeLessThan(20 * photos.ids.length);
}, 30000);
