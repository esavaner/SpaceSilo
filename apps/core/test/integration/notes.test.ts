import type { AuthResponse as Account } from '@repo/shared/server';
import { beforeAll, expect, it } from 'vitest';
import { expectJson, expectStatus } from '../fixtures/core';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

type NoteVersion = { id: string; updatedAt: string };

it('reports readable note text and trash bytes without a storage scan', async () => {
  const { prisma, outsider, requestJson, expectRequest } = team;
  const url = '/notes/storage';
  await expectRequest(401, url);
  const empty = { count: 0, bytes: 0 };
  expect(await requestJson(200, url, outsider)).toEqual({ active: empty, trash: empty });
  const data = { shelfId: 'personal-outsider', ownerId: outsider.user.id };
  const note = await prisma.note.create({ data: { ...data, title: 'Żółć', content: '🪶' } });
  const trashed = await prisma.note.create({ data: { ...data, content: 'old', deletedAt: new Date() } });
  try {
    const bytes = Buffer.byteLength('Żółć🪶');
    expect(await requestJson(200, url, outsider)).toEqual({
      active: { count: 1, bytes },
      trash: { count: 1, bytes: 3 },
    });
    await expectRequest(200, '/notes/' + note.id, outsider, 'DELETE');
    expect(await requestJson(200, url, outsider)).toEqual({ active: empty, trash: { count: 2, bytes: bytes + 3 } });
  } finally {
    await prisma.note.deleteMany({ where: { id: { in: [note.id, trashed.id] } } });
  }
});

it('searches and pages active notes and purges beyond the first Trash page', async () => {
  const { prisma, owner, reader, shelfAdmin, requestJson, expectRequest } = team;
  const shelfId = 'shared-shelf';
  const data = { shelfId, ownerId: owner.user.id };
  const first = await prisma.note.create({ data: { ...data, title: 'Find-Here', content: 'first', pinned: true } });
  const second = await prisma.note.create({ data: { ...data, content: 'find-here too' } });
  const url = '/notes?shelfIds=shared-shelf&query=FIND-HERE&take=1';
  expect(await requestJson(200, url, reader)).toMatchObject([{ id: first.id }]);
  expect(await requestJson(200, url + '&skip=1', reader)).toMatchObject([{ id: second.id }]);
  await prisma.note.createMany({
    data: Array.from({ length: 1001 }, () => ({ ...data, deletedAt: new Date(), content: 'find-here' })),
  });
  expect(await requestJson(200, url + '&skip=2', reader)).toEqual([]);
  const unrelated = await prisma.note.create({
    data: { ...data, shelfId: 'personal-editor', content: 'separate', deletedAt: new Date() },
  });
  const page = { section: 'notes', shelfIds: [shelfId], skip: 1000, take: 10 };
  expect((await requestJson(201, '/trash/page', reader, 'POST', page)).items).toHaveLength(1);
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', {
    kind: 'note',
    action: 'purge',
    shelfIds: [shelfId],
    ids: 'all',
  });
  expect(await prisma.note.count({ where: { shelfId, deletedAt: { not: null } } })).toBe(0);
  expect(await prisma.note.findUnique({ where: { id: unrelated.id } })).not.toBeNull();
  await prisma.note.delete({ where: { id: unrelated.id } });
  await expectRequest(200, '/notes/' + first.id, reader);
  await prisma.note.deleteMany({ where: { id: { in: [first.id, second.id] } } });
});

it('applies read, edit, admin, and owner levels to notes', async () => {
  const { prisma, owner, editor, reader, shelfAdmin, outsider, request, requestJson, expectRequest } = team;
  const createNote = (account: Account, content: string) =>
    request('/notes', account, 'POST', { shelfId: 'shared-shelf', content });
  const updateNote = (account: Account, id: string, updatedAt: string) =>
    request(`/notes/${id}`, account, 'PATCH', { content: 'Updated', updatedAt });

  const { id: noteId, updatedAt: noteUpdatedAt }: NoteVersion = await expectJson(201, createNote(owner, 'Owner note'));
  await expectRequest(200, `/notes/${noteId}`, reader);
  await expectRequest(401, `/notes/${noteId}`, outsider);
  await expectStatus(403, updateNote(reader, noteId, noteUpdatedAt));
  await expectStatus(200, updateNote(editor, noteId, noteUpdatedAt));
  for (const account of [reader, outsider]) {
    await expectStatus(403, createNote(account, 'Unauthorized note'));
  }

  const { id, updatedAt }: NoteVersion = await expectJson(201, createNote(editor, 'Editor matrix note'));
  await expectStatus(200, updateNote(editor, id, updatedAt));
  await expectRequest(403, '/notes/' + id, reader, 'DELETE');
  await expectRequest(200, '/notes/' + id, editor, 'DELETE');
  await expectRequest(404, '/notes/' + id, reader);
  await expectStatus(404, updateNote(editor, id, updatedAt));
  const preview = '/notes/' + id + '/trash';
  await expectRequest(401, preview, outsider);
  expect(await requestJson(200, preview, reader)).toMatchObject({
    id,
    content: 'Updated',
    deletedAt: expect.any(String),
  });
  const action = { shelfIds: ['shared-shelf'], kind: 'note', ids: [id], action: 'restore' };
  await expectRequest(403, '/trash', reader, 'PATCH', action);
  await expectRequest(403, '/trash', editor, 'PATCH', { ...action, action: 'purge' });
  await expectRequest(200, '/trash', editor, 'PATCH', action);
  await expectRequest(200, '/notes/' + id, reader);
  await expectRequest(404, preview, reader);
  await expectRequest(200, `/notes/${id}`, shelfAdmin, 'DELETE');
  await expectRequest(200, '/trash', shelfAdmin, 'PATCH', { ...action, action: 'purge' });
  expect(await prisma.note.findUnique({ where: { id } })).toBeNull();
  await expectStatus(201, createNote(shelfAdmin, 'Admin matrix note'));
  await expectStatus(201, createNote(owner, 'Owner matrix note'));
});

it('stores note pins and colors and rejects stale writes', async () => {
  const { editor, requestJson, expectRequest } = team;
  const note: NoteVersion = await requestJson(201, '/notes', editor, 'POST', {
    shelfId: 'shared-shelf',
    content: 'Pinned checklist',
    color: '#123456',
    pinned: true,
  });
  expect(note).toMatchObject({ color: '#123456', pinned: true });

  expect(
    await requestJson(200, `/notes/${note.id}`, editor, 'PATCH', {
      content: 'Updated checklist',
      color: null,
      updatedAt: note.updatedAt,
    })
  ).toMatchObject({ color: null, pinned: true, content: 'Updated checklist' });

  expect(
    await requestJson(409, `/notes/${note.id}`, editor, 'PATCH', {
      content: 'Stale checklist',
      updatedAt: note.updatedAt,
    })
  ).toMatchObject({ statusCode: 409, message: 'api.notesStaleUpdate' });

  expect(((await requestJson(200, '/notes', editor)) as Array<{ id: string }>)[0]?.id).toBe(note.id);

  await expectRequest(400, '/notes', editor, 'POST', {
    shelfId: 'shared-shelf',
    content: 'Invalid color',
    color: 'not-a-color',
  });
});

it('rejects edits and deletes of an owned note after shelf access is removed', async () => {
  const { owner, requestJson, expectRequest, createAuthorizedAccount, inviteToSharedShelf, acceptShelfInvite } = team;
  const formerEditor = await createAuthorizedAccount('former-editor');
  await inviteToSharedShelf(owner, formerEditor, 'edit');
  await acceptShelfInvite(formerEditor, 'shared-shelf');
  const body: NoteVersion = await requestJson(201, '/notes', formerEditor, 'POST', {
    shelfId: 'shared-shelf',
    content: 'Former editor note',
  });
  const id = body.id;
  await expectRequest(200, '/shelves/shared-shelf/remove_member', owner, 'PATCH', {
    userId: formerEditor.user.id,
  });
  await expectRequest(403, `/notes/${id}`, formerEditor, 'PATCH', {
    content: 'Changed',
    updatedAt: body.updatedAt,
  });
  await expectRequest(403, `/notes/${id}`, formerEditor, 'DELETE');
});
