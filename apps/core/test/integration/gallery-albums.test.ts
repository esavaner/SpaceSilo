import type {
  AlbumResponse,
  AuthResponse as Account,
  GalleryImagePageResponse,
  GalleryImageResponse,
  GalleryStatsResponse,
  MediaInfoResponse,
  Prisma,
} from '@repo/shared/server';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { uploadForm, sha256 } from '../fixtures/core';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;
const extraShelfId = 'extra-albums';

beforeAll(async () => {
  team = await startSharedShelf();
  await team.prisma.shelf.create({
    data: {
      id: extraShelfId,
      name: 'Extra',
      ownerId: team.owner.user.id,
      members: { create: { userId: team.editor.user.id, access: 'edit' } },
    },
  });
}, 120_000);

afterEach(async () => {
  const where = { shelfId: { in: ['shared-shelf', 'personal-owner', extraShelfId] } };
  await team.prisma.album.deleteMany({ where });
  await team.prisma.media.deleteMany({ where });
});

const createAlbum = (name: string, fields: Partial<Prisma.AlbumUncheckedCreateInput> = {}) =>
  team.prisma.album.create({ data: { name, ownerId: team.owner.user.id, shelfId: 'shared-shelf', ...fields } });

const albumWithPhotos = (id: string) =>
  team.prisma.album.findUniqueOrThrow({ where: { id }, include: { media: { select: { id: true } } } });

function uploadGalleryFile(
  actor: Account,
  fileName: string,
  content: string | Uint8Array,
  fields: { shelfId?: string; capturedAt?: string } = {}
): Promise<GalleryImageResponse> {
  return team.requestJson(201, '/gallery/photo', actor, 'POST', uploadForm(fileName, content, fields));
}

it('pages albums and photos together and purges only the selected trashed album', async () => {
  const { editor, reader, shelfAdmin, requestJson, expectRequest, createGalleryMedia } = team;
  const deletedAt = new Date();
  const album = await createAlbum('mixed-trash', { deletedAt });
  const photo = await createGalleryMedia('mixed-trash', { id: album.id, deletedAt });
  const shelfIds = ['shared-shelf'];
  const page = (skip: number, take = 1) =>
    requestJson(201, '/trash/page', reader, 'POST', { section: 'photos', shelfIds, skip, take });
  expect((await page(0, 2)).items).toMatchObject([
    { kind: 'album', id: album.id, gallery: { type: 'album', name: album.name } },
    {
      kind: 'photo',
      id: photo.id,
      gallery: { type: 'photo', imagePath: '/api/gallery/photo/' + photo.id + '/file' },
    },
  ]);
  expect((await page(1)).items).toMatchObject([{ kind: 'photo', id: photo.id }]);
  const purge = { kind: 'album', action: 'purge', ids: [album.id], shelfIds };
  await expectRequest(403, '/trash', editor, 'PATCH', purge);
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', purge);
  expect((await page(0)).items).toMatchObject([{ kind: 'photo', id: photo.id }]);
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', { ...purge, kind: 'photo', ids: 'all' });
  expect((await page(0)).items).toEqual([]);
});

it.each(['all', 'selected'])('restores %s albums to their nearest surviving parent within one shelf', async (scope) => {
  const { prisma, editor, requestJson } = team;
  const deletedAt = new Date();
  const trash = { shelfId: extraShelfId, deletedAt };
  const child = await createAlbum('leaf', trash);
  const root = await createAlbum('root', trash);
  const middle = await createAlbum('middle', { ...trash, parentId: root.id });
  await prisma.album.update({ where: { id: child.id }, data: { parentId: middle.id } });
  const other = await createAlbum('other', { deletedAt });
  const all = scope === 'all';
  const ids = all ? 'all' : [child.id, root.id];
  const action = { shelfIds: [extraShelfId], kind: 'album', ids, action: 'restore' };
  expect(await requestJson(200, '/trash', editor, 'PATCH', action)).toEqual({ count: all ? 3 : 2 });
  const album = (id: string) => prisma.album.findUniqueOrThrow({ where: { id } });
  expect((await album(root.id)).deletedAt).toBeNull();
  expect(await album(child.id)).toMatchObject({ deletedAt: null, parentId: all ? middle.id : root.id });
  expect(await album(middle.id)).toMatchObject({ deletedAt: all ? null : deletedAt, parentId: root.id });
  expect((await album(other.id)).deletedAt).toEqual(deletedAt);
});

it('enforces shelf access when creating and editing an album with photos', async () => {
  const { owner, editor, reader, shelfAdmin, outsider, requestJson, expectRequest, createGalleryMedia } = team;
  const fields = { name: 'Editor album', shelfId: 'shared-shelf' };
  const photo = await uploadGalleryFile(owner, 'linked.jpg', 'linked photo', { shelfId: fields.shelfId });
  const personal = await createGalleryMedia('private-album-photo', { shelfId: 'personal-owner' });
  await expectRequest(403, '/gallery/album', reader, 'POST', fields);
  await expectRequest(400, '/gallery/album', owner, 'POST', { ...fields, photoIds: [personal.id] });
  const photoIds = [photo.id];
  const album: AlbumResponse = await requestJson(201, '/gallery/album', editor, 'POST', { ...fields, photoIds });
  expect(album).toEqual({ ...fields, id: expect.any(String), parentId: null });
  expect((await albumWithPhotos(album.id)).media).toEqual([{ id: photo.id }]);

  const page: GalleryImagePageResponse = await requestJson(200, `/gallery?parentAlbumId=${album.id}`, reader);
  expect(page.items).toMatchObject([{ id: photo.id }]);
  await expectRequest(200, `/gallery/photo/${photo.id}`, reader);
  await expectRequest(401, `/gallery/photo/${photo.id}`, outsider);
  await expectRequest(403, `/gallery/album/${album.id}`, reader, 'PATCH', { name: 'Reader change' });
  await expectRequest(200, `/gallery/album/${album.id}`, editor, 'PATCH', { name: 'Editor change' });
  await expectRequest(403, '/gallery/photo/trash', reader, 'PATCH', { photoIds });
  await expectRequest(200, '/gallery/photo/trash', editor, 'PATCH', { photoIds });
  await expectRequest(400, '/gallery/photo/trash', owner, 'PATCH', { photoIds: 'all' });
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', {
    kind: 'photo',
    action: 'restore',
    shelfIds: ['shared-shelf'],
    ids: photoIds,
  });
});

it('rejects the entire photo selection if one shelf is unavailable for editing', async () => {
  const { prisma, owner, editor, expectRequest, createGalleryMedia } = team;
  const photos = await Promise.all([
    createGalleryMedia('bulk-first'),
    createGalleryMedia('bulk-second'),
    createGalleryMedia('bulk-private', { shelfId: 'personal-owner' }),
  ]);
  const photoIds = photos.map(({ id }) => id);
  const activeCount = () => prisma.media.count({ where: { id: { in: photoIds }, deletedAt: null } });
  await expectRequest(403, '/gallery/photo/trash', editor, 'PATCH', { photoIds });
  expect(await activeCount()).toBe(3);
  await expectRequest(200, '/gallery/photo/trash', owner, 'PATCH', { photoIds });
  expect(await activeCount()).toBe(0);
});

it('lists only album summaries and confirms only requested photo memberships', async () => {
  const { editor, reader, requestJson, expectRequest, createGalleryMedia } = team;
  const album = await createAlbum('Picker');
  await createAlbum('Child', { parentId: album.id });
  const deletedAt = new Date();
  await createAlbum('Hidden', { parentId: album.id, deletedAt });
  const albums = { connect: { id: album.id } };
  await createGalleryMedia('picker-existing', { albums });
  await createGalleryMedia('picker-removed', { albums, deletedAt });
  const added = await createGalleryMedia('picker-added');
  const path = `/gallery/album/${album.id}/photos`;
  const body = { photoIds: [added.id, added.id] };
  await expectRequest(403, path, reader, 'POST', body);
  expect(await requestJson(201, path, editor, 'POST', body)).toEqual({
    id: album.id,
    shelfId: album.shelfId,
    deletedAt: null,
    photoIds: [added.id],
  });
  const summaries: { id: string }[] = await requestJson(200, '/gallery/album?shelfId=shared-shelf', reader);
  expect(summaries.find(({ id }) => id === album.id)).toEqual({
    id: album.id,
    name: album.name,
    shelfId: album.shelfId,
    parentId: null,
    createdAt: album.createdAt.toISOString(),
    capturedAt: expect.any(String),
    photoCount: 2,
    subalbumCount: 1,
  });
});

it('supports album trash actions, recursive deletion, and restore fallback', async () => {
  const { prisma, editor, reader, requestJson, expectRequest, createGalleryMedia } = team;
  async function albumWithPhoto(name: string, parentId: string, date: string) {
    const capturedAt = new Date(date);
    const album = await createAlbum(name, { parentId, capturedAt });
    const media = await createGalleryMedia(name, { capturedAt, albums: { connect: { id: album.id } } });
    return { id: album.id, mediaId: media.id };
  }

  const moveParent = await createAlbum('Move parent', { capturedAt: '2024-01-01T00:00:00.000Z' });
  const moveTarget = await albumWithPhoto('move-target', moveParent.id, '2024-06-15');
  const moveChild = await albumWithPhoto('move-child', moveTarget.id, '2024-05-15');
  const recursiveGrandparent = await createAlbum('Recursive grandparent');
  const recursiveRoot = await albumWithPhoto('recursive-root', recursiveGrandparent.id, '2024-04-30');
  const recursiveDescendant = await albumWithPhoto('recursive-descendant', recursiveRoot.id, '2024-04-15');
  const mediaIds = [moveTarget, moveChild, recursiveRoot, recursiveDescendant].map(({ mediaId }) => mediaId);

  const move = { childAction: 'move-to-parent' };
  await expectRequest(403, `/gallery/album/${moveTarget.id}`, reader, 'DELETE', move);
  await expectRequest(200, `/gallery/album/${moveTarget.id}`, editor, 'DELETE', move);

  expect(await prisma.album.findUniqueOrThrow({ where: { id: moveChild.id } })).toMatchObject({
    deletedAt: null,
    parentId: moveParent.id,
  });
  const recomputedMoveParent = await prisma.album.findUniqueOrThrow({ where: { id: moveParent.id } });
  expect(recomputedMoveParent.capturedAt).toEqual(new Date('2024-05-15T00:00:00.000Z'));

  await expectRequest(200, `/gallery/album/${recursiveRoot.id}`, editor, 'DELETE', {
    childAction: 'delete-recursively',
  });

  expect(await prisma.media.count({ where: { id: { in: mediaIds }, deletedAt: null } })).toBe(mediaIds.length);

  const active: { id: string }[] = await requestJson(200, '/gallery/album', reader);
  const activeIds = active.map(({ id }) => id);
  for (const album of [moveTarget, recursiveRoot, recursiveDescendant]) {
    expect(await albumWithPhotos(album.id)).toMatchObject({ deletedAt: expect.any(Date), media: [] });
    expect(activeIds).not.toContain(album.id);
  }
  expect(activeIds).toContain(moveChild.id);

  for (const [album, parent] of [
    [moveTarget, moveParent],
    [recursiveDescendant, recursiveGrandparent],
    [recursiveRoot, recursiveGrandparent],
  ]) {
    await expectRequest(200, '/trash', editor, 'PATCH', {
      shelfIds: ['shared-shelf'],
      kind: 'album',
      ids: [album.id],
      action: 'restore',
    });
    expect(await prisma.album.findUniqueOrThrow({ where: { id: album.id } })).toMatchObject({
      deletedAt: null,
      parentId: parent.id,
    });
  }
});

it('stores gallery uploads in the selected shelf reserved date path', async () => {
  const { prisma, tempDir, editor, reader, requestJson, expectRequest } = team;
  const fields = { shelfId: 'shared-shelf', capturedAt: '2024-05-06T12:00:00.000Z' };
  await expectRequest(403, '/gallery/photo', reader, 'POST', uploadForm('reader.jpg', 'reader data', fields));
  const result = await uploadGalleryFile(editor, 'holiday.cr2', 'shelf upload data', fields);
  const sidecar = await uploadGalleryFile(editor, 'holiday.cr2.xmp', 'shelf sidecar data', {
    shelfId: fields.shelfId,
  });
  expect(sidecar.id).toBe(result.id);

  const media = await prisma.media.findUniqueOrThrow({ where: { id: result.id }, include: { files: true } });
  expect(result.shelfId).toBe('shared-shelf');
  expect(media.shelfId).toBe('shared-shelf');
  const original = 'shared-shelf/_media/2024/05/holiday.cr2';
  expect(media.path).toBe(original);
  expect(media.files.map((file) => file.path).sort()).toEqual([original, original + '.xmp']);
  expect(await readFile(join(tempDir, 'storage', original), 'utf8')).toBe('shelf upload data');

  const derivativeImage = await sharp({
    create: { width: 1921, height: 1081, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .jpeg()
    .toBuffer();
  const { id } = await uploadGalleryFile(editor, 'derivative-layout.jpg', derivativeImage, {
    shelfId: 'shared-shelf',
    capturedAt: '2024-05-07T12:00:00.000Z',
  });
  const derivativeMedia = await prisma.media.findUniqueOrThrow({
    where: { id },
    select: { hash: true, thumbnailPath: true },
  });
  const stem = `shared-shelf/2024/05/${derivativeMedia.hash.slice(0, 16)}`;
  const thumbnail = `thumbnails/${stem}.jpg`;
  expect(derivativeMedia.thumbnailPath).toBe(thumbnail);
  for (const path of [thumbnail, `previews/${stem}.preview`]) {
    expect((await lstat(join(tempDir, 'appdata', path))).isFile()).toBe(true);
  }

  const infoBody: MediaInfoResponse = await requestJson(200, `/gallery/photo/${result.id}/info`, reader);
  expect(infoBody).toMatchObject({ shelfId: 'shared-shelf', shelfName: 'Shared' });
  expect(infoBody.files[0]?.path).toBe(media.path);
});

it('defaults uploads to the personal shelf and scopes exact deduplication by shelf', async () => {
  const { prisma, owner, findPersonalShelf } = team;
  const personalShelf = await findPersonalShelf(owner);
  const content = 'same content in two shelves';
  const capturedAt = '2024-06-01T00:00:00.000Z';
  const shared = await uploadGalleryFile(owner, 'shared-copy.bin', content, { shelfId: 'shared-shelf', capturedAt });
  const personal = await uploadGalleryFile(owner, 'personal-copy.bin', content, { capturedAt });
  expect(shared.shelfId).toBe('shared-shelf');
  expect(personal.shelfId).toBe(personalShelf.id);
  expect(shared.id).not.toBe(personal.id);
  expect(await prisma.mediaFile.count({ where: { hash: sha256(content) } })).toBe(2);
});

it('supports same-shelf album parent moves and rejects unsafe moves', async () => {
  const { prisma, editor, reader, expectRequest, createGalleryMedia } = team;
  const firstParent = await createAlbum('SPA-91 first parent');
  const secondParent = await createAlbum('SPA-91 second parent');
  const targetAlbum = await createAlbum('SPA-91 target');
  const descendant = await createAlbum('SPA-91 descendant', { parentId: targetAlbum.id });
  const crossShelfParent = await createAlbum('SPA-91 cross parent', { shelfId: extraShelfId });
  const preservedMedia = await createGalleryMedia('spa91-preserved', {
    capturedAt: '2025-01-15T12:00:00.000Z',
    albums: { connect: { id: targetAlbum.id } },
  });
  const moveAlbum = (status: number, parentId: string, account = editor) =>
    expectRequest(status, `/gallery/album/${targetAlbum.id}`, account, 'PATCH', { parentId });
  const getTarget = () => prisma.album.findUniqueOrThrow({ where: { id: targetAlbum.id } });

  await moveAlbum(403, firstParent.id, reader);
  await moveAlbum(200, firstParent.id);
  const beforeMove = await getTarget();
  expect(beforeMove.parentId).toBe(firstParent.id);
  for (const unsafeParent of [targetAlbum, descendant, crossShelfParent]) {
    await moveAlbum(400, unsafeParent.id);
  }
  await moveAlbum(200, secondParent.id);
  expect((await getTarget()).parentId).toBe(secondParent.id);

  // Another edit can finish between checking permissions and moving the children.
  using _staleLookup = vi.spyOn(prisma.album, 'findUnique').mockResolvedValueOnce(beforeMove);
  await expectRequest(200, `/gallery/album/${targetAlbum.id}`, editor, 'DELETE', { childAction: 'move-to-parent' });

  expect(await albumWithPhotos(targetAlbum.id)).toMatchObject({ deletedAt: expect.any(Date), media: [] });
  expect(await prisma.album.findUniqueOrThrow({ where: { id: descendant.id } })).toMatchObject({
    deletedAt: null,
    parentId: secondParent.id,
  });
  expect((await prisma.media.findUniqueOrThrow({ where: { id: preservedMedia.id } })).deletedAt).toBeNull();
});

it('permanently removes only trashed albums in admin-accessible shelves', async () => {
  const { prisma, owner, editor, requestJson, expectRequest, createGalleryMedia } = team;
  const activeAlbum = await createAlbum('SPA-91 active album', { shelfId: extraShelfId });
  const trash = { shelfId: extraShelfId, deletedAt: '2025-01-02T00:00:00.000Z' };
  const trashedParent = await createAlbum('SPA-91 trashed parent', trash);
  const trashedChild = await createAlbum('SPA-91 trashed child', { ...trash, parentId: trashedParent.id });
  const preservedMedia = await createGalleryMedia('spa91-purge-preserved', {
    shelfId: extraShelfId,
    albums: { connect: { id: trashedChild.id } },
  });

  const purge = { shelfIds: [extraShelfId], kind: 'album', action: 'purge', ids: 'all' };
  await expectRequest(403, '/trash', editor, 'PATCH', purge);
  const where = { id: extraShelfId };
  await prisma.shelf.update({ where, data: { deletedAt: new Date() } });
  try {
    expect(await requestJson(200, '/gallery/album?shelfId=' + extraShelfId, owner)).toEqual([]);
    await expectRequest(403, '/trash', owner, 'PATCH', purge);
  } finally {
    await prisma.shelf.update({ where, data: { deletedAt: null } });
  }
  expect(await requestJson(200, '/trash', owner, 'PATCH', purge)).toEqual({ count: 2 });
  expect(await prisma.album.count({ where: { id: { in: [trashedParent.id, trashedChild.id] } } })).toBe(0);
  expect(await prisma.album.findUnique({ where: { id: activeAlbum.id } })).not.toBeNull();
  expect(await prisma.media.findUnique({ where: { id: preservedMedia.id } })).not.toBeNull();
});

it('removes only requested album membership and refreshes album metadata', async () => {
  const { prisma, editor, reader, outsider, requestJson, expectRequest, createGalleryMedia } = team;
  const newestDate = new Date('2025-05-10T12:00:00.000Z');
  const olderDate = new Date('2024-02-10T12:00:00.000Z');
  const removedPhoto = await createGalleryMedia('spa89-newest', {
    thumbnailPath: 'shared-shelf/spa89-newest.jpg',
    capturedAt: newestDate,
    files: {
      create: ['jpg', 'xmp'].map((extension) => ({
        originalName: 'spa89-newest.' + extension,
        path: 'shared-shelf/spa89-newest.' + extension,
        hash: 'spa89-newest-' + extension,
        size: 1,
        displayable: extension === 'jpg',
      })),
    },
  });
  const retainedPhoto = await createGalleryMedia('spa89-retained', {
    thumbnailPath: 'shared-shelf/spa89-retained.jpg',
    capturedAt: olderDate,
  });
  const personalPhoto = await createGalleryMedia('spa89-private', {
    capturedAt: olderDate,
    shelfId: 'personal-owner',
  });
  const parentAlbum = await createAlbum('SPA-89 parent', { capturedAt: newestDate });
  const targetAlbum = await createAlbum('SPA-89 target', {
    capturedAt: newestDate,
    parentId: parentAlbum.id,
    media: { connect: [{ id: removedPhoto.id }, { id: retainedPhoto.id }] },
  });
  const otherAlbum = await createAlbum('SPA-89 other membership', {
    capturedAt: newestDate,
    media: { connect: { id: removedPhoto.id } },
  });

  const disconnect = (actor: Account, photoIds: string[], status = 200) =>
    expectRequest(status, `/gallery/album/${targetAlbum.id}/photos`, actor, 'DELETE', { photoIds });
  for (const actor of [reader, outsider]) await disconnect(actor, [removedPhoto.id], 403);
  await disconnect(editor, [personalPhoto.id], 400);
  await disconnect(editor, [removedPhoto.id, 'missing-photo'], 400);
  expect((await albumWithPhotos(targetAlbum.id)).media).toHaveLength(2);

  const membership = async (parentAlbumId: string) => {
    const { items }: GalleryImagePageResponse = await requestJson(
      200,
      `/gallery?parentAlbumId=${parentAlbumId}&viewMode=photos-only`,
      reader
    );
    return items.find(({ id }) => id === removedPhoto.id)?.parentAlbumId;
  };
  expect(await membership(parentAlbum.id)).toBeUndefined();
  expect(await membership(targetAlbum.id)).toBe(targetAlbum.id);

  expect(await (await disconnect(editor, [removedPhoto.id, removedPhoto.id])).json()).toEqual({ count: 1 });
  expect(await (await disconnect(editor, [removedPhoto.id])).json()).toEqual({ count: 0 });

  expect(await albumWithPhotos(targetAlbum.id)).toMatchObject({
    media: [{ id: retainedPhoto.id }],
    capturedAt: olderDate,
  });
  expect((await albumWithPhotos(parentAlbum.id)).capturedAt).toEqual(olderDate);
  expect((await albumWithPhotos(otherAlbum.id)).media).toEqual([{ id: removedPhoto.id }]);
  const preservedPhoto = await prisma.media.findUniqueOrThrow({
    where: { id: removedPhoto.id },
    include: { files: { select: { id: true } } },
  });

  expect(preservedPhoto.deletedAt).toBeNull();
  expect(preservedPhoto.files.map(({ id }) => id).sort()).toEqual(removedPhoto.files.map(({ id }) => id).sort());

  const gallery: GalleryImagePageResponse = await requestJson(
    200,
    `/gallery?parentAlbumId=${parentAlbum.id}&viewMode=albums-only`,
    reader
  );
  expect(gallery.items.find(({ id }) => id === targetAlbum.id)).toMatchObject({
    photoCount: 1,
    thumbnailPath: `/api/gallery/photo/${retainedPhoto.id}/thumbnail`,
  });

  await disconnect(editor, [retainedPhoto.id]);
  expect(await albumWithPhotos(targetAlbum.id)).toMatchObject({ media: [], capturedAt: null });
  const emptyParent = await prisma.album.findUniqueOrThrow({ where: { id: parentAlbum.id } });
  expect(emptyParent.capturedAt).toBeNull();
});

it('returns gallery stats and lists only from shelves the caller can read', async () => {
  const { editor, reader, requestJson } = team;
  const photo = await uploadGalleryFile(editor, 'visible.bin', 'visible', { shelfId: 'shared-shelf' });
  const stats: GalleryStatsResponse = await requestJson(200, '/gallery/stats', reader);
  expect(stats).not.toHaveProperty('derivatives');
  const storage = await requestJson(201, '/files/storage', reader, 'POST');
  expect(storage).not.toHaveProperty('backups');
  expect(await requestJson(200, '/files/storage', reader)).toEqual(storage);
  const visible = stats.shelves.map(({ shelfId }) => shelfId).sort();
  expect(storage.shelves.map((shelf: { shelfId: string }) => shelf.shelfId).sort()).toEqual(visible);
  expect(visible).toEqual(['personal-reader', 'shared-shelf']);

  const gallery: GalleryImagePageResponse = await requestJson(200, '/gallery?shelfIds=shared-shelf', reader);
  expect(gallery.items).toContainEqual(expect.objectContaining({ id: photo.id }));
  expect(gallery.items.every((item) => item.shelfId === 'shared-shelf')).toBe(true);
});
