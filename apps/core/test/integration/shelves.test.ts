import type { AuthResponse as Account } from '@repo/shared/server';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

it('allows shelf members to read but rejects non-members', async () => {
  const { editor, reader, outsider, expectRequest } = team;
  await expectRequest(200, '/shelves/shared-shelf', reader);
  await expectRequest(200, '/shelves/shared-shelf', editor);
  await expectRequest(401, '/shelves/shared-shelf', outsider);
});

it('lists shelf access and counts without exposing member profiles until opening the shelf', async () => {
  const { serverOwner, serverAdmin, owner, editor, reader, shelfAdmin, outsider, requestJson } = team;
  const shared = async (account: Account) => {
    const shelves = await requestJson(200, '/shelves', account);
    return shelves.find(({ id }: { id: string }) => id === 'shared-shelf');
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

  const detail = await requestJson(200, '/shelves/shared-shelf', owner);
  expect(detail.members).toHaveLength(3);
  const member = detail.members.find(({ userId }: { userId: string }) => userId === editor.user.id);
  expect(member.user).toMatchObject({ id: editor.user.id, email: editor.user.email });
  expect(member.user).not.toHaveProperty('settings');
});

it('rejects shelf changes by a non-owner member', async () => {
  const { editor, expectRequest } = team;
  await expectRequest(403, '/shelves/shared-shelf', editor, 'PATCH', { name: 'Changed' });
});

it('validates shelf members during shelf creation', async () => {
  const { prisma, owner, outsider, expectRequest } = team;
  await expectRequest(400, '/shelves', owner, 'POST', {
    id: 'invalid-members',
    name: 'Invalid members',
    members: [{ userId: 'missing-user', access: 'edit' }],
  });
  expect(await prisma.shelf.findUnique({ where: { id: 'invalid-members' } })).toBeNull();

  await expectRequest(400, '/shelves', owner, 'POST', {
    id: 'invalid-member-access',
    name: 'Invalid access',
    members: [{ userId: outsider.user.id, access: 'owner' }],
  });
  expect(await prisma.shelf.findUnique({ where: { id: 'invalid-member-access' } })).toBeNull();
});

it('creates invites without granting membership until acceptance and supports declining', async () => {
  const {
    prisma,
    owner,
    shelfAdmin,
    outsider,
    requestJson,
    expectRequest,
    createAuthorizedAccount,
    inviteToSharedShelf,
    shelfInvite,
  } = team;
  const membership = (account: Account) =>
    prisma.shelfMember.findUnique({
      where: { shelfId_userId: { shelfId: 'shared-shelf', userId: account.user.id } },
    });
  const invitee = await createAuthorizedAccount('invite-accept');
  const decliningInvitee = await createAuthorizedAccount('invite-decline');

  await inviteToSharedShelf(owner, invitee, 'edit');
  expect(await membership(invitee)).toBeNull();

  const pendingInvite = await shelfInvite(invitee, 'shared-shelf');
  expect(pendingInvite).toMatchObject({ shelfId: 'shared-shelf', status: 'pending' });
  await expectRequest(404, `/shelves/invites/${pendingInvite.id}/accept`, outsider, 'POST');

  await expectRequest(200, `/shelves/invites/${pendingInvite.id}/accept`, invitee, 'POST');
  expect(await membership(invitee)).toMatchObject({ access: 'edit' });
  await expectRequest(404, `/shelves/invites/${pendingInvite.id}/accept`, invitee, 'POST');

  await inviteToSharedShelf(shelfAdmin, decliningInvitee, 'read');
  const declineInvite = await shelfInvite(decliningInvitee, 'shared-shelf');
  await expectRequest(200, `/shelves/invites/${declineInvite.id}/decline`, decliningInvitee, 'POST');
  expect(await membership(decliningInvitee)).toBeNull();
  expect(await requestJson(200, '/shelves/invites', decliningInvitee)).toEqual([]);
  await expectRequest(200, '/shelves/shared-shelf/leave', invitee, 'POST');
});

it('rejects ambiguous personal shelf flags instead of hiding invitations', async () => {
  const { owner, expectRequest } = team;
  await expectRequest(400, '/shelves', owner, 'POST', { name: 'Invalid', personal: null });
  await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { personal: 'false' });
});

it('does not allow other members or pending invites in personal shelves', async () => {
  const { prisma, owner, outsider, expectRequest, findPersonalShelf } = team;
  const personal = await findPersonalShelf(owner);

  await expectRequest(403, `/shelves/${personal.id}/add_members`, owner, 'PATCH', {
    members: [{ userId: outsider.user.id, access: 'read' }],
  });
  expect(
    await prisma.shelfInvite.findUnique({
      where: { shelfId_inviteeId: { shelfId: personal.id, inviteeId: outsider.user.id } },
    })
  ).toBeNull();

  await expectRequest(400, '/shelves', owner, 'POST', {
    id: 'personal-with-member',
    name: 'Not personal',
    personal: true,
    members: [{ userId: outsider.user.id, access: 'read' }],
  });
  expect(await prisma.shelf.findUnique({ where: { id: 'personal-with-member' } })).toBeNull();

  await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { personal: true });
});

it('allows members to leave and transfers ownership to an existing member', async () => {
  const { prisma, owner, expectRequest, createAuthorizedAccount, inviteToSharedShelf, acceptShelfInvite } = team;
  const leavingMember = await createAuthorizedAccount('leaving-member');
  await inviteToSharedShelf(owner, leavingMember, 'read');
  await acceptShelfInvite(leavingMember, 'shared-shelf');

  await expectRequest(200, '/shelves/shared-shelf/leave', leavingMember, 'POST');
  await expectRequest(401, '/shelves/shared-shelf', leavingMember);
  await expectRequest(403, '/shelves/shared-shelf/leave', owner, 'POST');

  const nextOwner = await createAuthorizedAccount('next-owner');
  await expectRequest(201, '/shelves', owner, 'POST', {
    id: 'transfer-ownership-shelf',
    name: 'Transfer ownership',
    members: [{ userId: nextOwner.user.id, access: 'admin' }],
  });
  await acceptShelfInvite(nextOwner, 'transfer-ownership-shelf');

  await expectRequest(200, '/shelves/transfer-ownership-shelf/transfer_ownership', owner, 'POST', {
    userId: nextOwner.user.id,
  });
  expect(await prisma.shelf.findUniqueOrThrow({ where: { id: 'transfer-ownership-shelf' } })).toMatchObject({
    ownerId: nextOwner.user.id,
  });
  expect(
    await prisma.shelfMember.findUniqueOrThrow({
      where: { shelfId_userId: { shelfId: 'transfer-ownership-shelf', userId: owner.user.id } },
    })
  ).toMatchObject({ access: 'admin' });
  await expectRequest(200, '/shelves/transfer-ownership-shelf/leave', owner, 'POST');
  await expectRequest(403, '/shelves/transfer-ownership-shelf/leave', nextOwner, 'POST');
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
  expect(await requestJson(400, '/shelves', owner, 'POST', { id: '../outside', name: 'Unsafe' })).toMatchObject({
    message: 'api.filesInvalidPath',
  });
  expect(await prisma.shelf.findUnique({ where: { id: '../outside' } })).toBeNull();

  expect(
    await requestJson(400, '/users', serverOwner, 'POST', {
      email: 'unsafe-shelf@example.test',
      password: 'Test-password1',
      shelfId: '..\\outside',
    })
  ).toMatchObject({ message: 'api.filesInvalidPath' });
  expect(await prisma.user.findUnique({ where: { email: 'unsafe-shelf@example.test' } })).toBeNull();
});

it.skipIf(process.platform !== 'win32')('rejects a differently cased ID for an existing shelf directory', async () => {
  const { owner, requestJson } = team;
  expect(
    await requestJson(400, '/shelves', owner, 'POST', {
      id: 'SHARED-SHELF',
      name: 'Unsafe alias',
    })
  ).toMatchObject({ message: 'api.filesInvalidPath' });
});
