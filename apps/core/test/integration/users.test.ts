import type { UserResponse } from '@repo/shared/server';
import { compare } from 'bcrypt';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

async function expectStoredPassword(user: UserResponse, password: string) {
  expect(user).not.toHaveProperty('password');
  const stored = await team.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  expect(await compare(password, stored.password)).toBe(true);
  await expect(team.authService.login({ email: user.email, password })).resolves.toMatchObject({
    user: { id: user.id, role: user.role },
  });
}

it('only lets the owner create admins and provisions a personal shelf for new users', async () => {
  const { prisma, serverOwner, serverAdmin, reader, requestJson, expectRequest } = team;
  const weak = await requestJson(400, '/users', serverOwner, 'POST', { email: 'weak@example.test', password: 'short' });
  expect(weak.message).toBe('api.usersPasswordWeak');
  const password = 'New-account-password1';
  await expectRequest(403, '/users', reader, 'POST', {
    email: 'unexpected@example.test',
    password,
    shelfId: 'unexpected',
  });

  const requestedAdmin = { role: 'admin', password, email: 'created-by-admin@example.test', name: 'Created By Admin' };
  const regular: UserResponse = await requestJson(201, '/users', serverAdmin, 'POST', requestedAdmin);
  expect(regular).toMatchObject({ email: requestedAdmin.email, role: 'user' });
  await expectStoredPassword(regular, password);
  expect(await prisma.shelf.count({ where: { ownerId: regular.id, personal: true, deletedAt: null } })).toBe(1);

  const admin: UserResponse = await requestJson(201, '/users', serverOwner, 'POST', {
    email: 'created-admin@example.test',
    password,
    role: 'admin',
  });
  expect(admin.role).toBe('admin');
  expect(admin).not.toHaveProperty('password');
  await expectRequest(403, '/users', serverOwner, 'POST', {
    email: 'second-owner@example.test',
    password,
    role: 'owner',
    shelfId: 'personal-second-owner',
  });
});

it('restricts account details to authorized callers and exposes only public fields in search', async () => {
  const { serverAdmin, editor, reader, requestJson, expectRequest } = team;
  const response = await expectRequest(401, '/users');
  expect(response.headers.get('x-powered-by')).toBeNull();
  expect(response.headers.get('cache-control')).toContain('no-store');
  await expectRequest(403, '/users', reader);
  const listed: UserResponse[] = await requestJson(200, '/users', serverAdmin);
  expect(listed).toContainEqual(expect.objectContaining({ id: reader.user.id }));
  for (const user of listed) expect(user).not.toHaveProperty('password');

  expect(await requestJson(200, `/users/${reader.user.id}`, reader)).not.toHaveProperty('password');
  await expectRequest(403, `/users/${editor.user.id}`, reader);
  expect(await requestJson(200, `/users/${editor.user.id}`, serverAdmin)).not.toHaveProperty('password');

  const { id, email, name } = reader.user;
  expect(await requestJson(200, `/users/search/${email}`, editor)).toEqual([{ id, email, name }]);
});

it('enforces account edit permissions as the owner promotes and demotes a user', async () => {
  const { serverOwner, serverAdmin, editor, requestJson, expectRequest, createAuthorizedAccount } = team;
  const account = await createAuthorizedAccount('role-change');
  const path = `/users/${account.user.id}`;
  const ownerPath = `/users/${serverOwner.user.id}`;
  const profile = { name: 'Updated name', settings: { theme: 'dark' } };
  const updated: UserResponse = await requestJson(200, path, account, 'PATCH', profile);
  expect(updated).toMatchObject({ id: account.user.id, ...profile });
  expect(updated).not.toHaveProperty('password');

  for (const fields of [{ role: 'admin' }, { email: 'changed@example.test' }, { password: 'unverified-password' }]) {
    await expectRequest(403, path, account, 'PATCH', fields);
  }
  await expectRequest(403, `/users/${editor.user.id}`, account, 'PATCH', { name: 'Tampered' });
  await expectRequest(403, path, serverAdmin, 'PATCH', { role: 'admin' });
  await expectRequest(403, ownerPath, serverAdmin, 'PATCH', { password: 'admin-takeover-password' });
  await expectRequest(403, ownerPath, serverOwner, 'PATCH', { role: 'admin' });
  await expectRequest(403, path, serverOwner, 'PATCH', { role: 'owner' });

  const changeRole = (role: 'admin' | 'user') => requestJson(200, path, serverOwner, 'PATCH', { role });
  expect(await changeRole('admin')).toMatchObject({ role: 'admin' });
  await expectRequest(403, path, serverAdmin, 'PATCH', { name: 'Admin Vs Admin' });
  expect(await changeRole('user')).toMatchObject({ role: 'user' });

  const password = 'Rotated-by-admin-password1';
  const reset: UserResponse = await requestJson(200, path, serverAdmin, 'PATCH', { password });
  expect(reset).toMatchObject({ id: account.user.id, email: account.user.email, role: 'user' });
  await expectStoredPassword(reset, password);
});

it('updates a profile and revokes other sessions only after a verified password change', async () => {
  const { serverOwner, serverAdmin, authService, requestJson, expectRequest, createAuthorizedAccount } = team;
  for (const privileged of [serverAdmin, serverOwner]) {
    await expectRequest(403, `/users/${privileged.user.id}`, privileged, 'PATCH', { password: 'unverified' });
  }
  const account = await createAuthorizedAccount('profile-flow');
  const { id, email } = account.user;
  const login = (password: string) => authService.login({ email, password });
  const current = 'Test-password1';
  const next = 'NewPassword1';
  const other = await login(current);

  expect(await requestJson(200, '/users/me', account)).toMatchObject({ id, email, color: null });
  await expectRequest(400, '/users/me', account, 'PATCH', { color: 'not-a-color' });
  const profile = { name: 'Profile Flow', color: '#7c3aed' };
  expect(await requestJson(200, '/users/me', account, 'PATCH', profile)).toMatchObject({ id, ...profile });
  await expectRequest(400, '/users/me', account, 'PATCH', { email: 'changed@example.test' });

  const changePassword = (status: number, currentPassword: string, newPassword: string) =>
    expectRequest(status, '/users/me/password', account, 'POST', { currentPassword, newPassword });
  await changePassword(403, 'incorrect', next);
  await changePassword(400, current, 'weak');
  await expectRequest(200, '/users/me', other);
  await changePassword(204, current, next);
  await expectRequest(200, '/users/me', account);
  await expectRequest(401, '/users/me', other);
  await expect(authService.refresh({ refreshToken: other.refreshToken })).rejects.toMatchObject({ status: 401 });
  await expect(login(current)).rejects.toMatchObject({ status: 401 });
  await expect(login(next)).resolves.toMatchObject({ user: { id, color: profile.color } });
});

it('disables regular users immediately and allows an authorized admin to enable them again', async () => {
  const { prisma, serverOwner, serverAdmin, reader, authService, requestJson, expectRequest, createAuthorizedAccount } =
    team;
  const account = await createAuthorizedAccount('disable-target');
  const { id, email } = account.user;
  const path = `/users/${id}`;
  const login = () => authService.login({ email, password: 'Test-password1' });

  await expectRequest(403, path, reader, 'PATCH', { disabled: true });
  await expectRequest(403, `/users/${serverAdmin.user.id}`, serverAdmin, 'PATCH', { disabled: true });
  const disabled = await requestJson(200, path, serverAdmin, 'PATCH', { disabled: true });
  expect(disabled).toMatchObject({ id, disabledAt: expect.any(String) });
  expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  await expectRequest(401, '/users/me', account);
  await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken });
  await expect(login()).rejects.toMatchObject({ status: 401 });
  expect(await requestJson(200, `/users/search/${email}`, serverOwner)).toEqual([]);

  const enabled = await requestJson(200, path, serverAdmin, 'PATCH', { disabled: false });
  expect(enabled).toMatchObject({ id, disabledAt: null });
  await expect(login()).resolves.toMatchObject({ user: { id } });
});

it('limits account deletion by role even when the target has no personal shelf', async () => {
  const { prisma, serverOwner, serverAdmin, reader, requestJson, expectRequest } = team;
  const createTarget = (role: 'user' | 'admin') =>
    prisma.user.create({ data: { email: `removable-${role}@example.test`, password: 'unused', role } });
  const user = await createTarget('user');
  const admin = await createTarget('admin');
  const transfer = { personalShelfAction: 'transfer' };

  for (const [actor, id] of [
    [reader, user.id],
    [serverAdmin, serverOwner.user.id],
    [serverAdmin, admin.id],
    [serverOwner, serverOwner.user.id],
  ] as const) {
    await expectRequest(403, `/users/${id}`, actor, 'DELETE', transfer);
  }
  for (const [actor, id] of [
    [serverAdmin, user.id],
    [serverOwner, admin.id],
  ] as const) {
    const deleted = await requestJson(200, `/users/${id}`, actor, 'DELETE', transfer);
    expect(deleted).not.toHaveProperty('password');
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).deletedAt).toBeInstanceOf(Date);
  }
});

async function createAccountWithData(name: string) {
  const { prisma, tempDir, createAuthorizedAccount, findPersonalShelf, createGalleryMedia } = team;
  const account = await createAuthorizedAccount(name);
  const { id: shelfId } = await findPersonalShelf(account);
  const ownership = { ownerId: account.user.id, shelfId };
  const note = await prisma.note.create({ data: { ...ownership, content: 'Personal note' } });
  const media = await createGalleryMedia('keep', ownership);
  const files = join(tempDir, 'files', shelfId);
  const storage = join(tempDir, 'storage', shelfId);
  await writeFile(join(files, 'keep.txt'), 'personal data');
  await writeFile(join(storage, 'keep.jpg'), 'gallery data');
  return { account, shelfId, note, media, files, storage };
}

it('transfers the personal shelf and its contents while revoking access for the deleted user', async () => {
  const { prisma, serverAdmin, authService, requestJson, expectRequest } = team;
  const { account, shelfId, note, media, files, storage } = await createAccountWithData('transfer-target');
  const { id, email } = account.user;
  const deleted = await requestJson(200, `/users/${id}`, serverAdmin, 'DELETE', { personalShelfAction: 'transfer' });
  expect(deleted).toMatchObject({ id, disabledAt: expect.any(String), deletedAt: expect.any(String) });
  const ownerId = serverAdmin.user.id;
  expect(await prisma.shelf.findUniqueOrThrow({ where: { id: shelfId } })).toMatchObject({
    ownerId,
    personal: false,
    deletedAt: null,
  });
  expect(await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ ownerId, shelfId });
  expect(await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).toMatchObject({ ownerId, shelfId });
  expect(await readFile(join(files, 'keep.txt'), 'utf8')).toBe('personal data');
  expect(await readFile(join(storage, 'keep.jpg'), 'utf8')).toBe('gallery data');
  expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  await expectRequest(401, '/users/me', account);
  await expect(authService.login({ email, password: 'Test-password1' })).rejects.toMatchObject({ status: 401 });
});

it('removes personal shelf data and keeps a soft-deleted account out of the user list', async () => {
  const { prisma, serverOwner, requestJson, expectRequest } = team;
  const { account, shelfId, note, media, files, storage } = await createAccountWithData('delete-data-target');
  const { id } = account.user;
  await expectRequest(200, `/users/${id}`, serverOwner, 'DELETE', { personalShelfAction: 'delete' });
  expect((await prisma.user.findUniqueOrThrow({ where: { id } })).deletedAt).toBeInstanceOf(Date);
  expect((await prisma.shelf.findUniqueOrThrow({ where: { id: shelfId } })).deletedAt).toBeInstanceOf(Date);
  expect(await prisma.note.findUnique({ where: { id: note.id } })).toBeNull();
  expect(await prisma.media.findUnique({ where: { id: media.id } })).toBeNull();
  await expect(lstat(files)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(lstat(storage)).rejects.toMatchObject({ code: 'ENOENT' });
  const listed: UserResponse[] = await requestJson(200, '/users', serverOwner);
  expect(listed.some((user) => user.id === id)).toBe(false);
});
