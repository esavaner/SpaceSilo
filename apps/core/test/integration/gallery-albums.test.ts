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
import { beforeAll, expect, it, vi } from 'vitest';
import { expectStatus, uploadForm, sha256 } from '../fixtures/core';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

const createAlbum = (name: string, fields: Partial<Prisma.AlbumUncheckedCreateInput> = {}) =>
  team.prisma.album.create({ data: { name, ownerId: team.owner.user.id, shelfId: 'shared-shelf', ...fields } });

const albumWithPhotos = (id: string) =>
  team.prisma.album.findUniqueOrThrow({ where: { id }, include: { media: { select: { id: true } } } });

const createEditableShelf = (id: string) =>
  team.prisma.shelf.create({
    data: {
      id,
      name: id,
      ownerId: team.owner.user.id,
      members: { create: { userId: team.editor.user.id, access: 'edit' } },
    },
  });

async function removeAlbums(ids: string[]) {
  const where = { id: { in: ids } };
  await team.prisma.album.updateMany({ where, data: { parentId: null } });
  await team.prisma.album.deleteMany({ where });
}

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
  const { id: shelfId } = await createEditableShelf('restore-albums');
  const trash = { shelfId, deletedAt };
  const child = await createAlbum('leaf', trash);
  const root = await createAlbum('root', trash);
  const middle = await createAlbum('middle', { ...trash, parentId: root.id });
  await prisma.album.update({ where: { id: child.id }, data: { parentId: middle.id } });
  const other = await createAlbum('other', { deletedAt });
  const all = scope === 'all';
  const ids = all ? 'all' : [child.id, root.id];
  const action = { shelfIds: [shelfId], kind: 'album', ids, action: 'restore' };
  try {
    expect(await requestJson(200, '/trash', editor, 'PATCH', action)).toEqual({ count: all ? 3 : 2 });
    const album = (id: string) => prisma.album.findUniqueOrThrow({ where: { id } });
    expect(await album(child.id)).toMatchObject({ deletedAt: null, parentId: all ? middle.id : root.id });
    expect(await album(middle.id)).toMatchObject({ deletedAt: all ? null : deletedAt, parentId: root.id });
    expect((await album(other.id)).deletedAt).toEqual(deletedAt);
  } finally {
    await removeAlbums([child.id, middle.id, root.id, other.id]);
    await prisma.shelf.delete({ where: { id: shelfId } });
  }
});

it('uses shelf access for linked albums and media', async () => {
  const { owner, editor, reader, shelfAdmin, outsider, expectRequest, createGalleryMedia } = team;
  const { id: linkedMediaId } = await createGalleryMedia('linked-access', { capturedAt: new Date() });
  const { id: linkedAlbumId } = await createAlbum('Shared album');
  await expectRequest(200, `/gallery?parentAlbumId=${linkedAlbumId}`, reader);
  await expectRequest(200, `/gallery/photo/${linkedMediaId}`, reader);
  await expectRequest(401, `/gallery/photo/${linkedMediaId}`, outsider);
  await expectRequest(403, `/gallery/album/${linkedAlbumId}`, reader, 'PATCH', { name: 'Reader change' });
  await expectRequest(200, `/gallery/album/${linkedAlbumId}`, editor, 'PATCH', { name: 'Editor change' });
  await expectRequest(403, '/gallery/photo/trash', reader, 'PATCH', { photoIds: [linkedMediaId] });
  await expectRequest(200, '/gallery/photo/trash', editor, 'PATCH', { photoIds: [linkedMediaId] });
  await expectRequest(400, '/gallery/photo/trash', owner, 'PATCH', { photoIds: 'all' });
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', {
    kind: 'photo',
    action: 'restore',
    shelfIds: ['shared-shelf'],
    ids: [linkedMediaId],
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
  try {
    await expectRequest(403, '/gallery/photo/trash', editor, 'PATCH', { photoIds });
    expect(await prisma.media.count({ where: { id: { in: photoIds }, deletedAt: null } })).toBe(3);
    await expectRequest(200, '/gallery/photo/trash', owner, 'PATCH', { photoIds });
    expect(await prisma.media.count({ where: { id: { in: photoIds }, deletedAt: null } })).toBe(0);
  } finally {
    await prisma.media.deleteMany({ where: { id: { in: photoIds } } });
  }
});

it('lists only album summaries and confirms only requested photo memberships', async () => {
  const { prisma, editor, reader, requestJson, expectRequest, createGalleryMedia } = team;
  const album = await createAlbum('Picker');
  const child = await createAlbum('Child', { parentId: album.id });
  const deletedAt = new Date();
  const trashedChild = await createAlbum('Hidden', { parentId: album.id, deletedAt });
  const albums = { connect: { id: album.id } };
  const existing = await createGalleryMedia('picker-existing', { albums });
  const removed = await createGalleryMedia('picker-removed', { albums, deletedAt });
  const added = await createGalleryMedia('picker-added');
  try {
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
  } finally {
    await removeAlbums([album.id, child.id, trashedChild.id]);
    await prisma.media.deleteMany({ where: { id: { in: [existing.id, removed.id, added.id] } } });
  }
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
  const children = [moveTarget, moveChild, recursiveRoot, recursiveDescendant];
  const albumIds = [moveParent.id, recursiveGrandparent.id, ...children.map(({ id }) => id)];
  const mediaIds = children.map(({ mediaId }) => mediaId);

  try {
    await expectRequest(403, `/gallery/album/${moveTarget.id}`, reader, 'DELETE', {
      childAction: 'move-to-parent',
    });
    await expectRequest(200, `/gallery/album/${moveTarget.id}`, editor, 'DELETE', {
      childAction: 'move-to-parent',
    });

    expect(await prisma.album.findUniqueOrThrow({ where: { id: moveChild.id } })).toMatchObject({
      deletedAt: null,
      parentId: moveParent.id,
    });
    const recomputedMoveParent = await prisma.album.findUniqueOrThrow({ where: { id: moveParent.id } });
    expect(recomputedMoveParent.capturedAt).toEqual(new Date('2024-05-15T00:00:00.000Z'));

    await expectRequest(200, `/gallery/album/${recursiveRoot.id}`, editor, 'DELETE', {
      childAction: 'delete-recursively',
    });

    for (const album of [moveTarget, recursiveRoot, recursiveDescendant]) {
      expect(await albumWithPhotos(album.id)).toMatchObject({ deletedAt: expect.any(Date), media: [] });
    }
    expect(await prisma.media.count({ where: { id: { in: mediaIds }, deletedAt: null } })).toBe(mediaIds.length);

    const active: { id: string }[] = await requestJson(200, '/gallery/album', reader);
    const activeIds = active.map(({ id }) => id);
    expect(activeIds).not.toContain(moveTarget.id);
    expect(activeIds).not.toContain(recursiveRoot.id);
    expect(activeIds).not.toContain(recursiveDescendant.id);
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
  } finally {
    await removeAlbums(albumIds);
    await prisma.media.deleteMany({ where: { id: { in: mediaIds } } });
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
  expect(media.path).toBe('shared-shelf/_media/2024/05/holiday.cr2');
  expect(media.files.map((file) => file.path)).toEqual([
    'shared-shelf/_media/2024/05/holiday.cr2',
    'shared-shelf/_media/2024/05/holiday.cr2.xmp',
  ]);
  expect(await readFile(join(tempDir, 'storage', 'shared-shelf', '_media', '2024', '05', 'holiday.cr2'), 'utf8')).toBe(
    'shelf upload data'
  );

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
  const derivativeName = `${derivativeMedia.hash.slice(0, 16)}.jpg`;
  expect(derivativeMedia.thumbnailPath).toBe(`thumbnails/shared-shelf/2024/05/${derivativeName}`);
  expect(
    (await lstat(join(tempDir, 'appdata', 'thumbnails', 'shared-shelf', '2024', '05', derivativeName))).isFile()
  ).toBe(true);
  expect(
    (
      await lstat(
        join(tempDir, 'appdata', 'previews', 'shared-shelf', '2024', '05', derivativeName.replace('.jpg', '.preview'))
      )
    ).isFile()
  ).toBe(true);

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
  expect(
    await prisma.mediaFile.count({
      where: { hash: sha256(content) },
    })
  ).toBe(2);
});

it('keeps albums and their media in one shelf', async ({ onTestFinished }) => {
  const { prisma, owner, editor, reader, requestJson, expectRequest, createGalleryMedia } = team;
  const { id: linkedMediaId } = await createGalleryMedia('linked-album', { capturedAt: new Date() });
  const personalPhoto = await createGalleryMedia('private-album-photo', { shelfId: 'personal-owner' });
  onTestFinished(async () => {
    await prisma.media.delete({ where: { id: personalPhoto.id } });
  });

  await expectRequest(403, '/gallery/album', reader, 'POST', {
    name: 'Reader album',
    shelfId: 'shared-shelf',
  });

  const album: AlbumResponse = await requestJson(201, '/gallery/album', editor, 'POST', {
    name: 'Editor album',
    shelfId: 'shared-shelf',
    photoIds: [linkedMediaId],
  });
  expect(album).toEqual({ id: expect.any(String), name: 'Editor album', shelfId: 'shared-shelf', parentId: null });
  expect(await albumWithPhotos(album.id)).toMatchObject({ media: [{ id: linkedMediaId }] });

  await expectRequest(400, '/gallery/album', owner, 'POST', {
    name: 'Mixed album',
    shelfId: 'shared-shelf',
    photoIds: [personalPhoto.id],
  });
});

it('supports same-shelf album parent moves and rejects unsafe moves', async () => {
  const { prisma, editor, reader, request, expectRequest, createGalleryMedia } = team;
  const crossShelf = await createEditableShelf('spa91-cross-shelf');
  const firstParent = await createAlbum('SPA-91 first parent');
  const secondParent = await createAlbum('SPA-91 second parent');
  const targetAlbum = await createAlbum('SPA-91 target');
  const descendant = await createAlbum('SPA-91 descendant', { parentId: targetAlbum.id });
  const crossShelfParent = await createAlbum('SPA-91 cross parent', { shelfId: crossShelf.id });
  const preservedMedia = await createGalleryMedia('spa91-preserved', {
    capturedAt: '2025-01-15T12:00:00.000Z',
    albums: { connect: { id: targetAlbum.id } },
  });
  const albumIds = [firstParent.id, secondParent.id, targetAlbum.id, descendant.id, crossShelfParent.id];
  const moveAlbum = (parentId: string, account = editor) =>
    request(`/gallery/album/${targetAlbum.id}`, account, 'PATCH', { parentId });
  const getTarget = () => prisma.album.findUniqueOrThrow({ where: { id: targetAlbum.id } });

  try {
    await expectStatus(403, moveAlbum(firstParent.id, reader));
    await expectStatus(200, moveAlbum(firstParent.id));
    const beforeMove = await getTarget();
    expect(beforeMove.parentId).toBe(firstParent.id);
    for (const unsafeParent of [targetAlbum, descendant, crossShelfParent]) {
      await expectStatus(400, moveAlbum(unsafeParent.id));
    }
    await expectStatus(200, moveAlbum(secondParent.id));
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
  } finally {
    await removeAlbums(albumIds);
    await prisma.media.deleteMany({ where: { id: preservedMedia.id } });
    await prisma.shelf.delete({ where: { id: crossShelf.id } });
  }
});

it('permanently removes only trashed albums in admin-accessible shelves', async () => {
  const { prisma, owner, editor, requestJson, expectRequest, createGalleryMedia } = team;
  const shelf = await createEditableShelf('spa91-purge-shelf');
  const activeAlbum = await createAlbum('SPA-91 active album', { shelfId: shelf.id });
  const trash = { shelfId: shelf.id, deletedAt: '2025-01-02T00:00:00.000Z' };
  const trashedParent = await createAlbum('SPA-91 trashed parent', trash);
  const trashedChild = await createAlbum('SPA-91 trashed child', { ...trash, parentId: trashedParent.id });
  const preservedMedia = await createGalleryMedia('spa91-purge-preserved', {
    shelfId: shelf.id,
    albums: { connect: { id: trashedChild.id } },
  });

  try {
    const purge = (actor: Account, status = 200) =>
      expectRequest(status, '/trash', actor, 'PATCH', {
        shelfIds: [shelf.id],
        kind: 'album',
        action: 'purge',
        ids: 'all',
      });
    await purge(editor, 403);
    const where = { id: shelf.id };
    await prisma.shelf.update({ where, data: { deletedAt: new Date() } });
    expect(await requestJson(200, '/gallery/album?shelfId=' + shelf.id, owner)).toEqual([]);
    await purge(owner, 403);
    await prisma.shelf.update({ where, data: { deletedAt: null } });
    expect(await (await purge(owner)).json()).toEqual({ count: 2 });
    expect(await prisma.album.count({ where: { id: { in: [trashedParent.id, trashedChild.id] } } })).toBe(0);
    expect(await prisma.album.findUnique({ where: { id: activeAlbum.id } })).not.toBeNull();
    expect(await prisma.media.findUnique({ where: { id: preservedMedia.id } })).not.toBeNull();
  } finally {
    await prisma.album.deleteMany({ where: { shelfId: shelf.id } });
    await prisma.media.deleteMany({ where: { id: preservedMedia.id } });
    await prisma.shelf.delete({ where: { id: shelf.id } });
  }
});

it('removes only requested album membership and refreshes album metadata', async () => {
  const { prisma, owner, editor, reader, outsider, requestJson, expectRequest, findPersonalShelf, createGalleryMedia } =
    team;
  const personalShelf = await findPersonalShelf(owner);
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
    shelfId: personalShelf.id,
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

  try {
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

    const updatedTarget = await albumWithPhotos(targetAlbum.id);
    const updatedParent = await albumWithPhotos(parentAlbum.id);
    const preservedOtherAlbum = await albumWithPhotos(otherAlbum.id);
    const preservedPhoto = await prisma.media.findUniqueOrThrow({
      where: { id: removedPhoto.id },
      include: { files: { select: { id: true } } },
    });

    expect(updatedTarget.media).toEqual([{ id: retainedPhoto.id }]);
    expect(updatedTarget.capturedAt?.toISOString()).toBe(olderDate.toISOString());
    expect(updatedParent.capturedAt?.toISOString()).toBe(olderDate.toISOString());
    expect(preservedOtherAlbum.media).toEqual([{ id: removedPhoto.id }]);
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
  } finally {
    await prisma.album.deleteMany({ where: { id: { in: [targetAlbum.id, otherAlbum.id] } } });
    await prisma.album.deleteMany({ where: { id: parentAlbum.id } });
    await prisma.media.deleteMany({
      where: { id: { in: [removedPhoto.id, retainedPhoto.id, personalPhoto.id] } },
    });
  }
});

it('returns gallery stats and lists only from shelves the caller can read', async () => {
  const { editor, reader, requestJson } = team;
  const photo = await uploadGalleryFile(editor, 'visible.bin', 'visible', { shelfId: 'shared-shelf' });
  const stats: GalleryStatsResponse = await requestJson(200, '/gallery/stats', reader);
  expect(stats).not.toHaveProperty('derivatives');
  const storage = await requestJson(201, '/files/storage', reader, 'POST');
  expect(storage).not.toHaveProperty('backups');
  expect(await requestJson(200, '/files/storage', reader)).toEqual(storage);
  expect(storage.shelves.map((shelf: { shelfId: string }) => shelf.shelfId).sort()).toEqual(
    stats.shelves.map((shelf) => shelf.shelfId).sort()
  );
  expect(stats.shelves.map((shelf) => shelf.shelfId)).toEqual(
    expect.arrayContaining(['shared-shelf', 'personal-reader'])
  );
  expect(stats.shelves.map((shelf) => shelf.shelfId)).not.toContain('personal-owner');

  const gallery: GalleryImagePageResponse = await requestJson(200, '/gallery?shelfIds=shared-shelf', reader);
  expect(gallery.items).toContainEqual(expect.objectContaining({ id: photo.id }));
  expect(gallery.items.every((item) => item.shelfId === 'shared-shelf')).toBe(true);
});
