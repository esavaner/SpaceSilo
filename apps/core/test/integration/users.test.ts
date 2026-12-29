import type { UserResponse, UserSearchResponse } from '@repo/shared/server';
import { compare } from 'bcrypt';
import { lstat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

it('rejects unauthenticated user management requests', async () => {
  const { expectRequest } = team;
  const response = await expectRequest(401, '/users');
  expect(response.headers.get('x-powered-by')).toBeNull();
  expect(response.headers.get('cache-control')).toContain('no-store');
});

it('restricts user creation roles to owner, hashes passwords, and omits password from responses', async () => {
  const { prisma, serverOwner, serverAdmin, reader, authService, requestJson, expectRequest } = team;
  expect(
    await requestJson(400, '/users', serverOwner, 'POST', {
      email: 'weak@example.test',
      password: 'short',
    })
  ).toMatchObject({ message: 'api.usersPasswordWeak' });
  await expectRequest(403, '/users', reader, 'POST', {
    email: 'unexpected@example.test',
    password: 'Test-password1',
    shelfId: 'unexpected',
  });

  const adminCreated: UserResponse = await requestJson(201, '/users', serverAdmin, 'POST', {
    email: 'created-by-admin@example.test',
    password: 'Admin-created-password1',
    name: 'Created By Admin',
    role: 'admin',
  });
  expect(adminCreated.role).toBe('user');
  expect(adminCreated).not.toHaveProperty('password');

  const storedAdminCreated = await prisma.user.findUniqueOrThrow({ where: { id: adminCreated.id } });
  expect(await compare('Admin-created-password1', storedAdminCreated.password)).toBe(true);
  expect(
    await prisma.shelf.findFirst({
      where: { ownerId: adminCreated.id, personal: true, deletedAt: null },
    })
  ).not.toBeNull();
  await expect(
    authService.login({ email: 'created-by-admin@example.test', password: 'Admin-created-password1' })
  ).resolves.toMatchObject({ user: { id: adminCreated.id, role: 'user' } });

  const ownerCreatedAdmin: UserResponse = await requestJson(201, '/users', serverOwner, 'POST', {
    email: 'created-admin@example.test',
    password: 'Owner-created-password1',
    role: 'admin',
  });
  expect(ownerCreatedAdmin.role).toBe('admin');
  expect(ownerCreatedAdmin).not.toHaveProperty('password');

  await expectRequest(403, '/users', serverOwner, 'POST', {
    email: 'second-owner@example.test',
    password: 'Owner-created-password1',
    role: 'owner',
    shelfId: 'personal-second-owner',
  });
});

it('restricts user listing and user detail lookups while keeping search minimal', async () => {
  const { serverAdmin, editor, reader, requestJson, expectRequest } = team;
  await expectRequest(403, '/users', reader);
  const listedUsers: UserResponse[] = await requestJson(200, '/users', serverAdmin);
  expect(listedUsers.length).toBeGreaterThan(0);
  for (const item of listedUsers) {
    expect(item).not.toHaveProperty('password');
  }

  expect(await requestJson(200, `/users/${reader.user.id}`, reader)).not.toHaveProperty('password');

  await expectRequest(403, `/users/${editor.user.id}`, reader);
  await expectRequest(200, `/users/${editor.user.id}`, serverAdmin);

  const searchResults: UserSearchResponse[] = await requestJson(200, '/users/search/reader@example.test', editor);
  expect(searchResults.length).toBeGreaterThan(0);
  for (const item of searchResults) {
    expect(Object.keys(item).sort()).toEqual(['email', 'id', 'name']);
  }
});

it('enforces PATCH /users/:id ownership, owner-only role updates, and bcrypt password hashing', async () => {
  const {
    prisma,
    serverOwner,
    serverAdmin,
    editor,
    reader,
    authService,
    requestJson,
    expectRequest,
    createAuthorizedAccount,
  } = team;
  const selfUpdated: UserResponse = await requestJson(200, `/users/${reader.user.id}`, reader, 'PATCH', {
    name: 'Reader Self Name',
    settings: { theme: 'dark' },
  });
  expect(selfUpdated).toMatchObject({ id: reader.user.id, name: 'Reader Self Name', settings: { theme: 'dark' } });
  expect(selfUpdated).not.toHaveProperty('password');

  await expectRequest(403, `/users/${reader.user.id}`, reader, 'PATCH', { role: 'admin' });
  await expectRequest(403, `/users/${editor.user.id}`, reader, 'PATCH', { name: 'Tampered' });
  await expectRequest(403, `/users/${reader.user.id}`, reader, 'PATCH', { email: 'new-reader@example.test' });
  await expectRequest(403, `/users/${reader.user.id}`, reader, 'PATCH', { password: 'unverified-password' });

  await expectRequest(403, `/users/${editor.user.id}`, serverAdmin, 'PATCH', { role: 'admin' });
  await expectRequest(403, `/users/${serverOwner.user.id}`, serverAdmin, 'PATCH', {
    password: 'admin-takeover-password',
  });

  const target = await createAuthorizedAccount('role-change');
  const changeRole = (role: 'admin' | 'user') =>
    requestJson(200, `/users/${target.user.id}`, serverOwner, 'PATCH', { role });
  expect(await changeRole('admin')).toMatchObject({ role: 'admin' });
  await expectRequest(403, `/users/${target.user.id}`, serverAdmin, 'PATCH', { name: 'Admin Vs Admin' });
  expect(await changeRole('user')).toMatchObject({ role: 'user' });

  await expectRequest(403, `/users/${target.user.id}`, serverOwner, 'PATCH', { role: 'owner' });
  await expectRequest(403, `/users/${serverOwner.user.id}`, serverOwner, 'PATCH', { role: 'admin' });

  expect(
    await requestJson(200, `/users/${target.user.id}`, serverAdmin, 'PATCH', {
      password: 'Rotated-by-admin-password1',
    })
  ).not.toHaveProperty('password');

  const stored = await prisma.user.findUniqueOrThrow({ where: { id: target.user.id } });
  expect(await compare('Rotated-by-admin-password1', stored.password)).toBe(true);
  await expect(
    authService.login({ email: target.user.email, password: 'Rotated-by-admin-password1' })
  ).resolves.toMatchObject({ user: { id: target.user.id } });
});

it('supports /users/me profile color updates and verified password changes', async () => {
  const { serverOwner, serverAdmin, authService, requestJson, expectRequest, createAuthorizedAccount } = team;
  for (const privileged of [serverAdmin, serverOwner]) {
    await expectRequest(403, `/users/${privileged.user.id}`, privileged, 'PATCH', { password: 'unverified' });
  }
  const account = await createAuthorizedAccount('profile-flow');
  const other = await authService.login({ email: account.user.email, password: 'Test-password1' });

  expect(await requestJson(200, '/users/me', account)).toMatchObject({
    id: account.user.id,
    email: account.user.email,
    color: null,
  });

  await expectRequest(400, '/users/me', account, 'PATCH', {
    color: 'not-a-color',
  });

  expect(
    await requestJson(200, '/users/me', account, 'PATCH', {
      name: 'Profile Flow',
      color: '#7c3aed',
    })
  ).toMatchObject({
    id: account.user.id,
    name: 'Profile Flow',
    color: '#7c3aed',
  });

  await expectRequest(400, '/users/me', account, 'PATCH', {
    email: 'changed@example.test',
  });
  await expectRequest(403, '/users/me/password', account, 'POST', {
    currentPassword: 'incorrect',
    newPassword: 'NewPassword1',
  });
  await expectRequest(400, '/users/me/password', account, 'POST', {
    currentPassword: 'Test-password1',
    newPassword: 'weak',
  });

  await expectRequest(200, '/users/me', other);
  await expectRequest(204, '/users/me/password', account, 'POST', {
    currentPassword: 'Test-password1',
    newPassword: 'NewPassword1',
  });
  await expectRequest(200, '/users/me', account);
  await expectRequest(401, '/users/me', other);
  await expect(authService.refresh({ refreshToken: other.refreshToken })).rejects.toMatchObject({ status: 401 });
  await expect(authService.login({ email: account.user.email, password: 'Test-password1' })).rejects.toMatchObject({
    status: 401,
  });
  await expect(authService.login({ email: account.user.email, password: 'NewPassword1' })).resolves.toMatchObject({
    user: { id: account.user.id, color: '#7c3aed' },
  });
});

it('disables regular users immediately and allows an authorized admin to enable them again', async () => {
  const {
    prisma,
    serverOwner,
    serverAdmin,
    reader,
    authService,
    request,
    requestJson,
    expectRequest,
    createAuthorizedAccount,
  } = team;
  const account = await createAuthorizedAccount('disable-target');

  await expectRequest(403, `/users/${account.user.id}`, reader, 'PATCH', {
    disabled: true,
  });
  await expectRequest(403, `/users/${serverAdmin.user.id}`, serverAdmin, 'PATCH', {
    disabled: true,
  });

  const disabled = await expectRequest(200, `/users/${account.user.id}`, serverAdmin, 'PATCH', {
    disabled: true,
  });
  expect(await disabled.json()).toMatchObject({ id: account.user.id, disabledAt: expect.any(String) });
  expect(await prisma.session.count({ where: { userId: account.user.id } })).toBe(0);
  await expectRequest(401, '/users/me', account);
  await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken });
  await expect(authService.login({ email: account.user.email, password: 'Test-password1' })).rejects.toMatchObject({
    status: 401,
  });
  const disabledSearch = await request('/users/search/disable-target@example.test', serverOwner);
  expect(await disabledSearch.json()).toEqual([]);

  expect(
    await requestJson(200, `/users/${account.user.id}`, serverAdmin, 'PATCH', {
      disabled: false,
    })
  ).toMatchObject({ id: account.user.id, disabledAt: null });
  await expect(authService.login({ email: account.user.email, password: 'Test-password1' })).resolves.toMatchObject({
    user: { id: account.user.id },
  });
});

it('allows owner and admin to delete regular users while protecting owner and admin accounts', async () => {
  const { prisma, serverOwner, serverAdmin, reader, requestJson, expectRequest } = team;
  const targetUser = await prisma.user.create({
    data: { email: 'removable-user@example.test', password: 'removable-password', role: 'user' },
  });
  const targetAdmin = await prisma.user.create({
    data: { email: 'removable-admin@example.test', password: 'removable-password', role: 'admin' },
  });

  for (const [actor, targetId] of [
    [reader, targetUser.id],
    [serverAdmin, serverOwner.user.id],
    [serverAdmin, targetAdmin.id],
    [serverOwner, serverOwner.user.id],
  ] as const) {
    await expectRequest(403, `/users/${targetId}`, actor, 'DELETE', { personalShelfAction: 'transfer' });
  }

  for (const [actor, id] of [
    [serverAdmin, targetUser.id],
    [serverOwner, targetAdmin.id],
  ] as const) {
    const deleted = await requestJson(200, `/users/${id}`, actor, 'DELETE', { personalShelfAction: 'transfer' });
    expect(deleted).not.toHaveProperty('password');
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).deletedAt).toBeInstanceOf(Date);
  }
});

it('transfers a deleted user personal shelf and content to the managing account', async () => {
  const { prisma, serverAdmin, authService, requestJson, expectRequest, createAuthorizedAccount, findPersonalShelf } =
    team;
  const account = await createAuthorizedAccount('transfer-target');
  const personalShelf = await findPersonalShelf(account);
  const note = await prisma.note.create({
    data: {
      content: 'Transfer this note',
      ownerId: account.user.id,
      shelfId: personalShelf.id,
    },
  });

  expect(
    await requestJson(200, `/users/${account.user.id}`, serverAdmin, 'DELETE', {
      personalShelfAction: 'transfer',
    })
  ).toMatchObject({
    id: account.user.id,
    disabledAt: expect.any(String),
    deletedAt: expect.any(String),
  });
  expect(await prisma.shelf.findUniqueOrThrow({ where: { id: personalShelf.id } })).toMatchObject({
    ownerId: serverAdmin.user.id,
    personal: false,
    deletedAt: null,
  });
  expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).ownerId).toBe(serverAdmin.user.id);
  expect(await prisma.session.count({ where: { userId: account.user.id } })).toBe(0);
  await expectRequest(401, '/users/me', account);
  await expect(authService.login({ email: account.user.email, password: 'Test-password1' })).rejects.toMatchObject({
    status: 401,
  });
});

it('deletes a user personal shelf data and keeps the account as a soft-deleted record', async () => {
  const { prisma, tempDir, serverOwner, requestJson, expectRequest, createAuthorizedAccount, findPersonalShelf } = team;
  const account = await createAuthorizedAccount('delete-data-target');
  const personalShelf = await findPersonalShelf(account);
  const fileShelfPath = join(tempDir, 'files', personalShelf.id);
  const storageShelfPath = join(tempDir, 'storage', personalShelf.id);
  await writeFile(join(fileShelfPath, 'keep.txt'), 'personal data');
  await writeFile(join(storageShelfPath, 'keep.jpg'), 'gallery data');
  const note = await prisma.note.create({
    data: {
      content: 'Delete this note',
      ownerId: account.user.id,
      shelfId: personalShelf.id,
    },
  });
  const media = await prisma.media.create({
    data: {
      path: `${personalShelf.id}/keep.jpg`,
      hash: 'delete-data-hash',
      stemKey: 'keep',
      ownerId: account.user.id,
      shelfId: personalShelf.id,
    },
  });

  await expectRequest(200, `/users/${account.user.id}`, serverOwner, 'DELETE', {
    personalShelfAction: 'delete',
  });
  expect((await prisma.user.findUniqueOrThrow({ where: { id: account.user.id } })).deletedAt).toBeInstanceOf(Date);
  expect((await prisma.shelf.findUniqueOrThrow({ where: { id: personalShelf.id } })).deletedAt).toBeInstanceOf(Date);
  expect(await prisma.note.findUnique({ where: { id: note.id } })).toBeNull();
  expect(await prisma.media.findUnique({ where: { id: media.id } })).toBeNull();
  await expect(lstat(fileShelfPath)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(lstat(storageShelfPath)).rejects.toMatchObject({ code: 'ENOENT' });
  const listed: UserResponse[] = await requestJson(200, '/users', serverOwner);
  expect(listed.some((user) => user.id === account.user.id)).toBe(false);
});
