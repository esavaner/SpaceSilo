import type { AuthResponse as Account, ShelfListResponse, ShelfResponse } from '@repo/shared/server';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

const membership = (shelfId: string, account: Account) =>
  team.prisma.shelfMember.findUnique({ where: { shelfId_userId: { shelfId, userId: account.user.id } } });

it('limits shelf visibility, member details and edits according to access', async () => {
  const { serverOwner, serverAdmin, owner, editor, reader, shelfAdmin, outsider, requestJson, expectRequest } = team;
  const shared = async (account: Account) => {
    const shelves: ShelfListResponse[] = await requestJson(200, '/shelves', account);
    return shelves.find(({ id }) => id === 'shared-shelf');
  };
  for (const [actor, access] of [
    [reader, 'read'],
    [editor, 'edit'],
    [shelfAdmin, 'admin'],
    [owner, 'owner'],
    [serverAdmin, 'owner'],
    [serverOwner, 'owner'],
  ] as const) {
    const shelf = await shared(actor);
    expect(shelf).toMatchObject({ name: 'Shared', ownerId: owner.user.id, access, memberCount: 3 });
    expect(shelf).not.toHaveProperty('members');
  }
  expect(await shared(outsider)).toBeUndefined();

  const path = '/shelves/shared-shelf';
  await expectRequest(401, path, outsider);
  await expectRequest(200, path, reader);
  await expectRequest(200, path, editor);
  await expectRequest(403, path, editor, 'PATCH', { name: 'Changed' });
  const detail: ShelfResponse = await requestJson(200, path, owner);
  expect(detail.members).toHaveLength(3);
  const member = detail.members.find(({ userId }) => userId === editor.user.id);
  expect(member?.user).toMatchObject({ id: editor.user.id, email: editor.user.email });
  expect(member?.user).not.toHaveProperty('settings');
});

it('rejects invalid members and personal flags before provisioning a shelf', async () => {
  const { prisma, owner, outsider, expectRequest } = team;
  const userId = outsider.user.id;
  for (const [id, fields] of [
    ['invalid-members', { members: [{ userId: 'missing-user', access: 'edit' }] }],
    ['invalid-member-access', { members: [{ userId, access: 'owner' }] }],
    ['personal-with-member', { personal: true, members: [{ userId, access: 'read' }] }],
    ['invalid-personal', { personal: null }],
  ] as const) {
    await expectRequest(400, '/shelves', owner, 'POST', { id, name: 'Invalid', ...fields });
    expect(await prisma.shelf.findUnique({ where: { id } })).toBeNull();
  }
});

it('prevents invitations to personal shelves and personal conversion of shared shelves', async () => {
  const { prisma, owner, outsider, expectRequest, findPersonalShelf } = team;
  const { id: shelfId } = await findPersonalShelf(owner);
  const inviteeId = outsider.user.id;
  await expectRequest(403, `/shelves/${shelfId}/add_members`, owner, 'PATCH', {
    members: [{ userId: inviteeId, access: 'read' }],
  });
  expect(await prisma.shelfInvite.count({ where: { shelfId, inviteeId } })).toBe(0);
  await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { personal: 'false' });
  await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { personal: true });
});

it('grants access only when the intended recipient accepts a pending invitation', async () => {
  const { owner, shelfAdmin, outsider, requestJson, expectRequest, inviteToSharedShelf, shelfInvite } = team;
  const id = 'shared-shelf';
  const invitee = await team.createAuthorizedAccount('invite-accept');
  await inviteToSharedShelf(owner, invitee, 'edit');
  expect(await membership(id, invitee)).toBeNull();
  await expectRequest(401, `/shelves/${id}`, invitee);

  const pending = await shelfInvite(invitee, id);
  expect(pending).toMatchObject({ shelfId: id, status: 'pending', access: 'edit' });
  const accept = `/shelves/invites/${pending.id}/accept`;
  await expectRequest(404, accept, outsider, 'POST');
  await expectRequest(200, accept, invitee, 'POST');
  try {
    expect(await membership(id, invitee)).toMatchObject({ access: 'edit' });
    await expectRequest(404, accept, invitee, 'POST');
  } finally {
    await expectRequest(200, `/shelves/${id}/leave`, invitee, 'POST');
  }

  await inviteToSharedShelf(shelfAdmin, outsider, 'read');
  const declined = await shelfInvite(outsider, id);
  await expectRequest(200, `/shelves/invites/${declined.id}/decline`, outsider, 'POST');
  expect(await membership(id, outsider)).toBeNull();
  expect(await requestJson(200, '/shelves/invites', outsider)).toEqual([]);
});

it('lets members leave but requires the owner to transfer ownership first', async () => {
  const { prisma, owner, reader, editor, expectRequest, acceptShelfInvite } = team;
  const id = 'transfer-ownership';
  const path = `/shelves/${id}`;
  await expectRequest(201, '/shelves', owner, 'POST', {
    id,
    name: 'Transfer ownership',
    members: [
      { userId: reader.user.id, access: 'read' },
      { userId: editor.user.id, access: 'admin' },
    ],
  });
  await expectRequest(400, path, owner, 'PATCH', { personal: true });
  await acceptShelfInvite(reader, id);
  await acceptShelfInvite(editor, id);
  await expectRequest(200, `${path}/leave`, reader, 'POST');
  await expectRequest(401, path, reader);
  await expectRequest(403, `${path}/leave`, owner, 'POST');

  await expectRequest(200, `${path}/transfer_ownership`, owner, 'POST', { userId: editor.user.id });
  expect((await prisma.shelf.findUniqueOrThrow({ where: { id } })).ownerId).toBe(editor.user.id);
  expect(await membership(id, owner)).toMatchObject({ access: 'admin' });
  expect(await membership(id, editor)).toBeNull();
  await expectRequest(200, `${path}/leave`, owner, 'POST');
  await expectRequest(403, `${path}/leave`, editor, 'POST');
});

it('reserves adoption of existing data directories for server administrators', async () => {
  const { prisma, tempDir, serverAdmin, outsider, expectRequest } = team;
  for (const root of ['files', 'storage']) {
    const id = 'unassigned-' + root;
    const directory = join(tempDir, root, id);
    await mkdir(directory);
    await writeFile(join(directory, 'saved.txt'), 'saved');
    const dto = { id, name: 'Recovered' };
    await expectRequest(403, '/shelves', outsider, 'POST', dto);
    expect(await prisma.shelf.findUnique({ where: { id } })).toBeNull();
    await expectRequest(201, '/shelves', serverAdmin, 'POST', dto);
    expect(await readFile(join(directory, 'saved.txt'), 'utf8')).toBe('saved');
  }
});

it('rejects unsafe shelf IDs before creating shelves or users', async () => {
  const { prisma, serverOwner, owner, requestJson } = team;
  const id = '../outside';
  const shelf = await requestJson(400, '/shelves', owner, 'POST', { id, name: 'Unsafe' });
  expect(shelf.message).toBe('api.filesInvalidPath');
  expect(await prisma.shelf.findUnique({ where: { id } })).toBeNull();

  const email = 'unsafe-shelf@example.test';
  const user = await requestJson(400, '/users', serverOwner, 'POST', {
    email,
    password: 'Test-password1',
    shelfId: '..\\outside',
  });
  expect(user.message).toBe('api.filesInvalidPath');
  expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
});

it.skipIf(process.platform !== 'win32')('rejects a differently cased ID for an existing shelf directory', async () => {
  const { owner, requestJson } = team;
  const alias = await requestJson(400, '/shelves', owner, 'POST', { id: 'SHARED-SHELF', name: 'Unsafe alias' });
  expect(alias.message).toBe('api.filesInvalidPath');
});
