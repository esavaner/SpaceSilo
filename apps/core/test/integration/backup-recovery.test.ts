import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { recoveryPair } from '../fixtures/backup-pair';
import { sha256 } from '../fixtures/core';
import { seedLibrary } from '../fixtures/recovery';

it('binds albums, access and edited dates to verified shelf originals, excluding Trash and removed profiles', async () => {
  const pair = await recoveryPair();
  const { prisma, directory, note } = pair;
  const { disabled, capturedAt, ownerId } = await seedLibrary(pair);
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
