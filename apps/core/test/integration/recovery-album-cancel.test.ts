import { expect, it } from 'vitest';
import { expectStatus } from '../fixtures/core';
import { recoverAlbums } from '../fixtures/recovery';

it('reports unsupported album members and cancels private albums together with the import', async () => {
  const { id, target, selection } = await recoverAlbums('unsupported.txt');
  const { db } = target;
  const owner = await db.user.findFirstOrThrow();
  const personal = await db.shelf.findFirstOrThrow();
  await target.post(id + '/import');
  expect((await target.wait('api.backup.memberUnsupported')).failedPath).toBe('photos/personal-admin/example.jpg');
  await expectStatus(409, target.get('/gallery/album'));
  await target.post(id + '/cancel');
  await target.wait(null);
  expect(await db.album.count()).toBe(0);
  expect(await db.mediaFile.count()).toBe(0);
  expect(await db.mediaDerivative.count()).toBe(0);
  expect(await db.note.count()).toBe(0);
  expect(await db.user.findMany()).toEqual([owner]);
  expect(await db.shelf.findMany()).toEqual([personal]);
  await target.post('prepare', selection);
}, 60000);
