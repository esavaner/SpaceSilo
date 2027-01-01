import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { recoveryPair } from '../fixtures/backup-pair';
import { sha256 } from '../fixtures/core';
import { seedFiles } from '../fixtures/storage';

it('binds albums, access and edited dates to verified shelf originals, excluding Trash and removed profiles', async () => {
  const pair = await recoveryPair();
  const { prisma, source, tempDir, directory, note, folder } = pair;
  const ownerId = source.adminId;
  const disabled = {
    id: 'disabled',
    email: 'disabled@example.test',
    name: 'Disabled',
    color: '#abcdef',
    disabledAt: new Date(),
    password: 'private-password',
  };
  await prisma.user.createMany({
    data: [disabled, { ...disabled, id: 'removed', email: 'removed@example.test', deletedAt: new Date() }],
  });
  await prisma.shelf.createMany({
    data: [
      { id: 'empty', name: 'Empty', ownerId },
      { id: 'shared', name: 'Family', ownerId, color: '#112233' },
    ],
  });
  await prisma.shelfMember.create({ data: { shelfId: 'shared', userId: disabled.id, access: 'edit' } });
  await prisma.note.create({ data: { shelfId: 'shared', ownerId: 'removed', content: 'kept' } });
  await prisma.note.create({ data: { shelfId: 'shared', ownerId, content: 'gone', deletedAt: new Date() } });
  await mkdir(join(folder, 'empty'));
  await seedFiles(join(tempDir, 'storage'), {
    'shared/example.jpg': 'original photo',
    'shared/example.jpg.xmp': 'sidecar',
    'shared/trash.jpg': 'trash',
    'shared/trash.xmp': 'trash',
    '_uploads/unfinished': 'unfinished',
    '_backups/received': 'ignored',
  });
  const capturedAt = new Date('2001-01-02T03:04:05.000Z');
  for (const [id, shelfId, name, deleted] of [
    ['one', 'personal-admin', 'example.jpg', false],
    ['two', 'shared', 'example.jpg', false],
    ['gone', 'shared', 'trash.jpg', true],
  ] as const) {
    const path = shelfId + '/' + name;
    const files = [
      { path, originalName: name, role: 'main', value: deleted ? 'trash' : 'original photo' },
      {
        path: deleted ? 'shared/trash.xmp' : path + '.xmp',
        originalName: 'companion.xmp',
        role: 'sidecar',
        value: deleted ? 'trash' : 'sidecar',
      },
    ];
    await prisma.media.create({
      data: {
        id,
        ownerId,
        shelfId,
        path,
        stemKey: name,
        hash: sha256(files[0].value),
        capturedAt,
        metadata: { captureDateEdited: true, private: 'skip-me' },
        deletedAt: deleted ? new Date() : null,
        files: {
          create: files.map(({ value, ...item }) => ({
            ...item,
            hash: sha256(value),
            size: value.length,
            displayable: true,
          })),
        },
      },
    });
  }
  const album = { shelfId: 'shared', ownerId, name: 'Family' };
  await prisma.album.create({ data: { ...album, id: 'root' } });
  await prisma.album.create({
    data: { ...album, id: 'child', parentId: 'root', capturedAt, media: { connect: [{ id: 'two' }, { id: 'gone' }] } },
  });
  await prisma.album.create({ data: { ...album, id: 'empty-album', parentId: 'child' } });
  const first = await pair.run();
  const date = join(directory, first.lastPublication!);
  expect(await pair.browse()).toMatchObject({
    snapshots: [
      {
        coverage: 'complete',
        createdAt: first.lastCompleteAt!.toISOString(),
        publishedAt: first.lastSuccessAt!.toISOString(),
      },
    ],
  });
  const meta = JSON.parse(await readFile(join(date, 'stats.json'), 'utf8'));
  expect(meta).toMatchObject({
    format: 1,
    sourceLabel: 'Home',
    coverage: 'complete',
    recovery: {
      ownerId: (await prisma.user.findFirstOrThrow({ where: { role: 'owner' } })).id,
      counts: {
        users: 3,
        removedAuthors: 1,
        shelves: 4,
        memberships: 1,
        albums: 3,
        media: 2,
        components: 4,
        albumMembers: 1,
      },
    },
  });
  expect(meta.stats.notes.count).toBe(2);
  const recovery = await readFile(join(date, 'recovery.ndjson'), 'utf8');
  expect(recovery).not.toMatch(/password|removed@example|skip-me|trash|session|publicKey/);
  const rows = recovery
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'disabled', disabled: true, color: disabled.color }),
      expect.objectContaining({ id: 'personal-admin', personal: true }),
      expect.objectContaining({ id: 'empty', personal: false }),
      { shelfId: 'shared', userId: 'disabled', access: 'edit' },
      expect.objectContaining({ id: 'two', captureDateEdited: true, capturedAt: capturedAt.toISOString() }),
      expect.objectContaining({ id: 'empty-album', parentId: 'child' }),
      {
        albumId: 'child',
        mediaId: 'two',
        shelfId: 'shared',
        path: 'shared/example.jpg',
        hash: sha256('original photo'),
      },
    ])
  );
  expect(await readFile(join(date, 'manifest.ndjson'), 'utf8')).not.toMatch(/trash|unfinished|received/);
  expect((await stat(join(date, 'files/personal-admin/folder/empty'))).isDirectory()).toBe(true);
  expect(JSON.parse(await readFile(join(date, 'notes/data', note.id + '.json'), 'utf8'))).toMatchObject({
    ownerId,
    content: note.content,
  });
  await prisma.album.update({ where: { id: 'child' }, data: { name: 'Renamed' } });
  await pair.approve({ daily: 1 });
  pair.state.dropCommit = true;
  const next = await pair.run();
  const newer = join(directory, next.lastPublication!);
  expect(await readFile(join(newer, 'recovery.ndjson'), 'utf8')).toContain('Renamed');
  expect((await stat(join(newer, 'photos/shared/example.jpg'))).ino).toBe(
    (await stat(join(date, 'photos/shared/example.jpg'))).ino
  );
  await writeFile(join(newer, 'recovery.ndjson'), recovery);
  expect((await pair.browse()).snapshots).toMatchObject([{ damage: 'metadata' }, { coverage: 'complete' }]);
  expect((await pair.read()).lastCompleteAt).toEqual(first.lastCapturedAt);
  expect((await pair.destination.send('', undefined, 'GET'))[0].lastCompleteAt).toBe(
    first.lastCapturedAt!.toISOString()
  );
  await pair.approve({ copyPhotos: false, daily: 0 });
  await pair.run();
  expect((await pair.browse()).snapshots).toMatchObject([
    { coverage: 'partial' },
    { damage: 'metadata' },
    { id: first.lastPublication, coverage: 'complete' },
  ]);
}, 120_000);
