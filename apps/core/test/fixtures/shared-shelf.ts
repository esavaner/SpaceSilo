import type { AuthResponse as Account, Prisma, ShelfInviteResponse } from '@repo/shared/server';
import { JwtService } from '@nestjs/jwt';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { AuthService } from '#build/services/auth.service';
import { UsersService } from '#build/services/users.service';
import { startCore, expectJson, expectStatus, httpRequest, uploadForm } from './core';

export const fileTransfers = [
  ['/files', 'PATCH'],
  ['/files/copy', 'POST'],
] as const;

export type SharedShelf = Awaited<ReturnType<typeof startSharedShelf>>;

export async function startSharedShelf() {
  const { app, apiUrl, prisma, tempDir } = await startCore();
  const authService = app.get(AuthService);
  const jwtService = app.get(JwtService);
  const usersService = app.get(UsersService);

  function request(
    path: string,
    actor?: Pick<Account, 'accessToken'>,
    method = 'GET',
    body?: object,
    headers?: Record<string, string>
  ) {
    return httpRequest(apiUrl + path, { token: actor?.accessToken, method, body, headers });
  }

  function expectRequest(status: number, ...args: Parameters<typeof request>) {
    return expectStatus(status, request(...args));
  }

  const requestJson = (status: number, ...args: Parameters<typeof request>) => expectJson(status, request(...args));

  const serverOwner: Account = await requestJson(201, '/setup', undefined, 'POST', {
    email: 'server-owner@example.test',
    password: 'Test-password1',
    name: 'Server owner',
    serverName: 'Test Stowfinch',
  });

  async function createAuthorizedAccount(name: string, role?: 'admin'): Promise<Account> {
    const created = await requestJson(201, '/users', serverOwner, 'POST', {
      email: `${name}@example.test`,
      password: 'Test-password1',
      name,
      shelfId: `personal-${name}`,
      role,
    });
    const account = await authService.login({ email: created.email, password: 'Test-password1' });
    expect(account.user.id).toBe(created.id);
    return account;
  }

  const [serverAdmin, owner, editor, reader, shelfAdmin, outsider] = await Promise.all([
    createAuthorizedAccount('server-admin', 'admin'),
    createAuthorizedAccount('owner'),
    createAuthorizedAccount('editor'),
    createAuthorizedAccount('reader'),
    createAuthorizedAccount('shelf-admin'),
    createAuthorizedAccount('outsider'),
  ]);

  const inviteToSharedShelf = (inviter: Account, invitee: Account, access: 'read' | 'edit') =>
    expectRequest(200, '/shelves/shared-shelf/add_members', inviter, 'PATCH', {
      members: [{ userId: invitee.user.id, access }],
    });

  async function shelfInvite(account: Account, shelfId: string) {
    const invites: ShelfInviteResponse[] = await requestJson(200, '/shelves/invites', account);
    const invite = invites.find((item) => item.shelfId === shelfId);
    expect(invite).toBeDefined();
    return invite!;
  }

  async function acceptShelfInvite(account: Account, shelfId: string) {
    const invite = await shelfInvite(account, shelfId);
    await expectRequest(200, `/shelves/invites/${invite.id}/accept`, account, 'POST');
  }

  await expectRequest(201, '/shelves', owner, 'POST', {
    id: 'shared-shelf',
    name: 'Shared',
    members: [
      { userId: editor.user.id, access: 'edit' },
      { userId: reader.user.id, access: 'read' },
      { userId: shelfAdmin.user.id, access: 'admin' },
    ],
  });
  for (const member of [editor, reader, shelfAdmin]) await acceptShelfInvite(member, 'shared-shelf');
  expect((await lstat(join(tempDir, 'storage', 'shared-shelf'))).isDirectory()).toBe(true);

  const findPersonalShelf = ({ user }: Account) =>
    prisma.shelf.findFirstOrThrow({ where: { ownerId: user.id, personal: true }, select: { id: true } });

  function uploadFile(actor: Account, fields: Record<string, string>, fileName: string, content: string) {
    return request('/files', actor, 'POST', uploadForm(fileName, content, fields, 'text/plain'));
  }

  async function fileViewerQuery(shelfId: string, fileUri: string) {
    const { token } = await requestJson(201, '/files/viewer-token', reader, 'POST', { shelfId, fileUri });
    return new URLSearchParams({ shelfId, fileUri, viewerToken: token });
  }

  function createGalleryMedia(stemKey: string, fields: Partial<Prisma.MediaUncheckedCreateInput> = {}) {
    const shelfId = fields.shelfId ?? 'shared-shelf';
    return prisma.media.create({
      data: {
        path: `${shelfId}/${stemKey}.jpg`,
        hash: `${stemKey}-hash`,
        stemKey,
        ownerId: owner.user.id,
        ...fields,
        shelfId,
      },
      include: { files: { select: { id: true } } },
    });
  }

  return {
    prisma,
    tempDir,
    serverOwner,
    serverAdmin,
    owner,
    editor,
    reader,
    shelfAdmin,
    outsider,
    authService,
    jwtService,
    usersService,
    request,
    requestJson,
    expectRequest,
    createAuthorizedAccount,
    inviteToSharedShelf,
    shelfInvite,
    acceptShelfInvite,
    findPersonalShelf,
    fileViewerQuery,
    uploadFile,
    createGalleryMedia,
  };
}
