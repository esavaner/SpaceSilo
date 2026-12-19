import { InternalServerErrorException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  AuthResponse as Account,
  GalleryScanRequest,
  GalleryScanResponse,
  GroupInviteResponse,
  Prisma,
} from '@repo/shared/server';
import { compare } from 'bcrypt';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { link, lstat, mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { unzipSync, strFromU8 } from 'fflate';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { coreFixture, expectStatus, httpRequest, importBuilt } from './core-fixture';

const startCore = coreFixture();
let prisma: import('../src/common/prisma.service').PrismaService;
let authService: import('../src/services/auth.service').AuthService;
let usersService: import('../src/services/users.service').UsersService;
let filesService: import('../src/services/files.service').FilesService;
let jwtService: JwtService;
let parseCorsOrigins: typeof import('../src/common/env.validation').parseCorsOrigins;
let tempDir: string;
let baseUrl: string;
let serverOwner: Account;
let serverAdmin: Account;
let owner: Account;
let editor: Account;
let reader: Account;
let groupAdmin: Account;
let outsider: Account;
let noteId: string;
let noteUpdatedAt: string;
let linkedAlbumId: string;
let linkedMediaId: string;

function request(
  path: string,
  actor?: Pick<Account, 'accessToken'>,
  method = 'GET',
  body?: object,
  headers?: Record<string, string>
) {
  return httpRequest(baseUrl + '/api' + path, { token: actor?.accessToken, method, body, headers });
}

function expectRequest(status: number, ...args: Parameters<typeof request>) {
  return expectStatus(status, request(...args));
}

const createAlbum = (name: string, fields: Partial<Prisma.AlbumUncheckedCreateInput> = {}) =>
  prisma.album.create({ data: { name, ownerId: owner.user.id, groupId: 'shared-group', ...fields } });

async function removeAlbums(ids: string[]) {
  const where = { id: { in: ids } };
  await prisma.album.updateMany({ where, data: { parentId: null } });
  await prisma.album.deleteMany({ where });
}

function createGalleryMedia(stemKey: string, fields: Partial<Prisma.MediaUncheckedCreateInput> = {}) {
  const groupId = fields.groupId ?? 'shared-group';
  return prisma.media.create({
    data: {
      url: '',
      path: `${groupId}/${stemKey}.jpg`,
      hash: `${stemKey}-hash`,
      stemKey,
      ownerId: owner.user.id,
      ...fields,
      groupId,
    },
  });
}

async function groupInvite(account: Account, groupId: string) {
  const response = await expectRequest(200, '/groups/invites', account);
  const invites: GroupInviteResponse[] = await response.json();
  const invite = invites.find((item) => item.groupId === groupId);
  expect(invite).toBeDefined();
  return invite!;
}

async function acceptGroupInvite(account: Account, groupId: string) {
  const invite = await groupInvite(account, groupId);
  await expectRequest(200, `/groups/invites/${invite.id}/accept`, account, 'POST');
}

async function scanGallery(options?: GalleryScanRequest) {
  const started = await expectRequest(201, '/gallery/scan', serverOwner, 'POST', options);
  expect(await started.json()).toMatchObject({ status: 'running' });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await expectRequest(200, '/gallery/scan/status', serverOwner);
    const status: GalleryScanResponse = await response.json();
    if (status.status !== 'running') {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('Gallery scan did not finish in time.');
}

function uploadGalleryFile(
  actor: Account,
  fileName: string,
  content: string | Uint8Array,
  fields: { groupId?: string; capturedAt?: string } = {}
) {
  const form = new FormData();
  Object.entries(fields).forEach(([name, value]) => {
    if (value) form.append(name, value);
  });
  const uploadContent = typeof content === 'string' ? content : new Uint8Array(content);
  form.append('file', new Blob([uploadContent], { type: 'application/octet-stream' }), fileName);

  return request('/gallery/photo', actor, 'POST', form);
}

function uploadFile(actor: Account, fields: Record<string, string>, fileName: string, content: string) {
  const form = new FormData();
  Object.entries(fields).forEach(([name, value]) => form.append(name, value));
  form.append('file', new Blob([content], { type: 'text/plain' }), fileName);

  return request('/files', actor, 'POST', form);
}

async function fileViewerQuery(groupId: string, fileUri: string) {
  const response = await expectRequest(201, '/files/viewer-token', reader, 'POST', { groupId, fileUri });
  const { token } = await response.json();
  return new URLSearchParams({ groupId, fileUri, viewerToken: token });
}

async function createAuthorizedAccount(name: string, role?: 'admin'): Promise<Account> {
  const response = await expectRequest(201, '/users', serverOwner, 'POST', {
    email: `${name}@example.test`,
    password: 'test-password',
    name,
    groupId: `personal-${name}`,
    role,
  });
  const created = await response.json();
  const account = await authService.login({ email: created.email, password: 'test-password' });
  expect(account.user.id).toBe(created.id);
  return account;
}

beforeAll(async () => {
  vi.stubEnv('CORS_ORIGINS', 'https://allowed.example, https://second.example');
  const fixture = await startCore({ http: true });
  const { app } = fixture;
  ({ prisma, tempDir } = fixture);
  ({ parseCorsOrigins } = await importBuilt<typeof import('../src/common/env.validation')>('common/env.validation'));
  const { AuthService } = await importBuilt<typeof import('../src/services/auth.service')>('services/auth.service');
  const { FilesService } = await importBuilt<typeof import('../src/services/files.service')>('services/files.service');
  const { UsersService } = await importBuilt<typeof import('../src/services/users.service')>('services/users.service');
  authService = app.get(AuthService);
  filesService = app.get(FilesService);
  usersService = app.get(UsersService);
  jwtService = app.get(JwtService);
  baseUrl = await app.getUrl();

  const setupResponse = await expectRequest(201, '/setup', undefined, 'POST', {
    email: 'server-owner@example.test',
    password: 'test-password',
    name: 'Server owner',
    serverName: 'Test SpaceSilo',
  });
  serverOwner = (await setupResponse.json()) as Account;

  serverAdmin = await createAuthorizedAccount('server-admin', 'admin');
  owner = await createAuthorizedAccount('owner');
  editor = await createAuthorizedAccount('editor');
  reader = await createAuthorizedAccount('reader');
  groupAdmin = await createAuthorizedAccount('group-admin');
  outsider = await createAuthorizedAccount('outsider');

  await expectRequest(201, '/groups', owner, 'POST', {
    id: 'shared-group',
    name: 'Shared',
    members: [
      { userId: editor.user.id, access: 'edit' },
      { userId: reader.user.id, access: 'read' },
      { userId: groupAdmin.user.id, access: 'admin' },
    ],
  });
  for (const member of [editor, reader, groupAdmin]) await acceptGroupInvite(member, 'shared-group');
  expect((await lstat(join(tempDir, 'storage', 'shared-group'))).isDirectory()).toBe(true);
  const note = await expectRequest(201, '/notes', owner, 'POST', {
    groupId: 'shared-group',
    content: 'Owner note',
  });
  const ownerNote = (await note.json()) as { id: string; updatedAt: string };
  noteId = ownerNote.id;
  noteUpdatedAt = ownerNote.updatedAt;
  linkedMediaId = (await createGalleryMedia('linked-media', { capturedAt: new Date() })).id;
  linkedAlbumId = (await createAlbum('Shared album')).id;
  await writeFile(join(tempDir, 'sentinel.txt'), 'private test data');
}, 120_000);

describe('backend permissions', () => {
  it('rejects unauthenticated user management requests', async () => {
    const response = await expectRequest(401, '/users');
    expect(response.headers.get('x-powered-by')).toBeNull();
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('signs access tokens with the trimmed, configured secret', () => {
    const verifier = new JwtService({ secret: process.env.JWT_SECRET!.trim() });
    expect(verifier.verify(serverOwner.accessToken)).toMatchObject({ sub: serverOwner.user.id, typ: 'access' });
  });

  it('rejects tokens signed with a different secret', async () => {
    const forged = new JwtService({ secret: 'another-instance-secret-at-least-32-chars' }).sign({
      sub: serverOwner.user.id,
      email: serverOwner.user.email,
      role: 'owner',
      typ: 'access',
    });
    await expectRequest(401, '/users', { accessToken: forged });
    await expectRequest(200, '/users', serverOwner);
  });

  it('allows group members to read but rejects non-members', async () => {
    await expectRequest(200, '/groups/shared-group', reader);
    await expectRequest(200, '/groups/shared-group', editor);
    await expectRequest(401, '/groups/shared-group', outsider);
  });

  it('rejects group changes by a non-owner member', async () => {
    await expectRequest(403, '/groups/shared-group', editor, 'PATCH', { name: 'Changed' });
  });

  it('validates group members during group creation', async () => {
    await expectRequest(400, '/groups', owner, 'POST', {
      id: 'invalid-members',
      name: 'Invalid members',
      members: [{ userId: 'missing-user', access: 'edit' }],
    });
    expect(await prisma.group.findUnique({ where: { id: 'invalid-members' } })).toBeNull();

    await expectRequest(400, '/groups', owner, 'POST', {
      id: 'invalid-member-access',
      name: 'Invalid access',
      members: [{ userId: outsider.user.id, access: 'owner' }],
    });
    expect(await prisma.group.findUnique({ where: { id: 'invalid-member-access' } })).toBeNull();
  });

  it('creates invites without granting membership until acceptance and supports declining', async () => {
    const membership = (account: Account) =>
      prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: 'shared-group', userId: account.user.id } },
      });
    const invitee = await createAuthorizedAccount('invite-accept');
    const decliningInvitee = await createAuthorizedAccount('invite-decline');

    await expectRequest(200, '/groups/shared-group/add_member', owner, 'PATCH', {
      userId: invitee.user.id,
      access: 'edit',
    });
    expect(await membership(invitee)).toBeNull();

    const pendingInvite = await groupInvite(invitee, 'shared-group');
    expect(pendingInvite).toMatchObject({ groupId: 'shared-group', status: 'pending' });
    await expectRequest(404, `/groups/invites/${pendingInvite.id}/accept`, outsider, 'POST');

    await expectRequest(200, `/groups/invites/${pendingInvite.id}/accept`, invitee, 'POST');
    expect(await membership(invitee)).toMatchObject({ access: 'edit' });
    await expectRequest(404, `/groups/invites/${pendingInvite.id}/accept`, invitee, 'POST');

    await expectRequest(200, '/groups/shared-group/add_member', groupAdmin, 'PATCH', {
      userId: decliningInvitee.user.id,
      access: 'read',
    });
    const declineInvite = await groupInvite(decliningInvitee, 'shared-group');
    await expectRequest(200, `/groups/invites/${declineInvite.id}/decline`, decliningInvitee, 'POST');
    expect(await membership(decliningInvitee)).toBeNull();
    expect(await request('/groups/invites', decliningInvitee).then((response) => response.json())).toEqual([]);
  });

  it('does not allow other members or pending invites in personal groups', async () => {
    const personal = await prisma.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });

    await expectRequest(403, `/groups/${personal.id}/add_member`, owner, 'PATCH', {
      userId: outsider.user.id,
      access: 'read',
    });
    expect(
      await prisma.groupInvite.findUnique({
        where: { groupId_inviteeId: { groupId: personal.id, inviteeId: outsider.user.id } },
      })
    ).toBeNull();

    await expectRequest(400, '/groups', owner, 'POST', {
      id: 'personal-with-member',
      name: 'Not personal',
      personal: true,
      members: [{ userId: outsider.user.id, access: 'read' }],
    });
    expect(await prisma.group.findUnique({ where: { id: 'personal-with-member' } })).toBeNull();

    await expectRequest(400, '/groups/shared-group', owner, 'PATCH', { personal: true });
  });

  it('allows members to leave and transfers ownership to an existing member', async () => {
    const leavingMember = await createAuthorizedAccount('leaving-member');
    await request('/groups/shared-group/add_member', owner, 'PATCH', {
      userId: leavingMember.user.id,
      access: 'read',
    });
    await acceptGroupInvite(leavingMember, 'shared-group');

    await expectRequest(200, '/groups/shared-group/leave', leavingMember, 'POST');
    await expectRequest(401, '/groups/shared-group', leavingMember);
    await expectRequest(403, '/groups/shared-group/leave', owner, 'POST');

    const nextOwner = await createAuthorizedAccount('next-owner');
    await expectRequest(201, '/groups', owner, 'POST', {
      id: 'transfer-ownership-group',
      name: 'Transfer ownership',
    });
    await expectRequest(200, '/groups/transfer-ownership-group/add_member', owner, 'PATCH', {
      userId: nextOwner.user.id,
      access: 'admin',
    });
    await acceptGroupInvite(nextOwner, 'transfer-ownership-group');

    await expectRequest(200, '/groups/transfer-ownership-group/transfer_ownership', owner, 'POST', {
      userId: nextOwner.user.id,
    });
    expect(await prisma.group.findUniqueOrThrow({ where: { id: 'transfer-ownership-group' } })).toMatchObject({
      ownerId: nextOwner.user.id,
    });
    expect(
      await prisma.groupMember.findUniqueOrThrow({
        where: { groupId_userId: { groupId: 'transfer-ownership-group', userId: owner.user.id } },
      })
    ).toMatchObject({ access: 'admin' });
    await expectRequest(200, '/groups/transfer-ownership-group/leave', owner, 'POST');
    await expectRequest(403, '/groups/transfer-ownership-group/leave', nextOwner, 'POST');
  });

  it('allows server owners and admins to list all groups', async () => {
    await expectRequest(200, '/groups/all', serverOwner);
    await expectRequest(200, '/groups/all', serverAdmin);
    await expectRequest(403, '/groups/all', owner);
  });

  it('scopes file search to selected readable groups before limiting results', async () => {
    const groups = ['personal-owner', 'shared-group'];
    const uri = 'pane-match';
    for (const groupId of groups) await mkdir(join(tempDir, 'files', groupId, uri), { recursive: true });
    const search = async (actor: Account, scope: string) =>
      (await expectRequest(200, '/files/search?query=pane-match&' + scope, actor)).json();
    for (const groupId of groups) {
      expect(await search(owner, 'limit=1&groupIds=' + groupId)).toEqual([
        expect.objectContaining({ groupId, uri, isDirectory: true }),
      ]);
    }
    const both = 'groupIds=personal-owner&groupIds=shared-group';
    expect(await search(owner, both)).toHaveLength(2);
    expect(await search(reader, both)).toEqual([expect.objectContaining({ groupId: 'shared-group' })]);
    expect(await search(reader, 'groupIds=personal-owner')).toEqual([]);
    await expectRequest(404, '/files/all', owner, 'POST', {
      items: [{ groupId: 'shared-group', path: 'missing-pane-folder' }],
    });
  });

  it('applies read, edit, admin, and owner levels to files', async () => {
    const groupId = 'shared-group';
    const sourceUri = 'permission-source.txt';
    await writeFile(join(tempDir, 'files', groupId, sourceUri), 'readable data');

    await expectRequest(201, '/files/all', reader, 'POST', { items: [{ groupId, path: '' }] });
    const search = await expectRequest(200, '/files/search?query=permission-source.txt', reader);
    expect(await search.json()).toContainEqual(expect.objectContaining({ groupId, uri: sourceUri }));
    const query = new URLSearchParams({ groupId, fileUri: sourceUri });
    await expectRequest(200, `/files/info?${query}`, reader);
    const download = await expectRequest(200, `/files/download?${query}`, reader);
    expect(await download.text()).toBe('readable data');
    await expectRequest(200, `/files?${query}`, reader);

    const expectForbidden = async (response: Response) => {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ message: 'api.groupsAccessDenied' });
    };
    const forbiddenWrites = [
      request('/files/folder', reader, 'POST', {
        groupId,
        newPath: '',
        name: 'reader-folder',
      }),
      uploadFile(reader, { groupId, newPath: '', name: 'reader-upload' }, 'reader.txt', 'reader data'),
      request('/files/upload-check', reader, 'POST', {
        groupId,
        newPath: '',
        name: 'reader-check.txt',
      }),
      request('/files', reader, 'PATCH', {
        groupId,
        fileUri: sourceUri,
        newPath: 'reader-target',
        name: 'moved.txt',
      }),
      request('/files', reader, 'PATCH', {
        groupId,
        fileUri: sourceUri,
        newPath: '',
        name: 'renamed.txt',
      }),
      request('/files/copy', reader, 'POST', {
        groupId,
        fileUri: sourceUri,
        newPath: '',
        name: 'copied.txt',
      }),
      request('/files', reader, 'DELETE', { groupId, fileUri: sourceUri }),
      request('/files/folder', outsider, 'POST', {
        groupId,
        newPath: '',
        name: 'outsider-folder',
      }),
    ];
    for (const response of forbiddenWrites) {
      await expectForbidden(await response);
    }

    await expectRequest(201, '/files/folder', editor, 'POST', {
      groupId,
      newPath: '',
      name: 'editor-folder',
    });
    const upload = await expectStatus(
      201,
      uploadFile(
        editor,
        { groupId, newPath: 'editor-folder', name: 'source.txt', conflict: 'rename' },
        'source.txt',
        'editor data'
      )
    );
    expect(await upload.json()).toMatchObject({
      filePath: 'editor-folder/source.txt',
    });
    await expectRequest(200, '/files', editor, 'PATCH', {
      groupId,
      fileUri: 'editor-folder/source.txt',
      newPath: 'editor-folder',
      name: 'renamed.txt',
    });
    await expectRequest(201, '/files/copy', editor, 'POST', {
      groupId,
      fileUri: 'editor-folder/renamed.txt',
      newPath: 'editor-folder',
      name: 'copied.txt',
    });
    await expectRequest(200, '/files', editor, 'DELETE', { groupId, fileUri: 'editor-folder/copied.txt' });
    for (const [actor, folder] of [
      [groupAdmin, 'admin-folder'],
      [owner, 'owner-folder'],
    ] as const) {
      await expectRequest(201, '/files/folder', actor, 'POST', { groupId, newPath: '', name: folder });
      await expectRequest(200, '/files', actor, 'DELETE', { groupId, fileUri: folder });
    }
  });

  it('keeps uploaded documents inert on both authenticated and viewer URLs', async () => {
    const groupId = 'shared-group';
    for (const extension of ['html', 'svg', 'js', 'xml']) {
      const fileUri = 'viewer-document.' + extension;
      await writeFile(join(tempDir, 'files', groupId, fileUri), 'document');
      const query = new URLSearchParams({ groupId, fileUri });
      const viewer = await fileViewerQuery(groupId, fileUri);
      for (const response of [
        await expectRequest(200, `/files/download?${query}`, reader),
        await expectRequest(200, `/files/download?${viewer}`),
      ]) {
        expect(response.headers.get('content-type')).toContain('application/octet-stream');
        expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
        expect(response.headers.get('content-security-policy')).toContain('sandbox');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        expect(await response.text()).toBe('document');
      }
    }
  });

  it('streams file previews with MIME types and byte ranges', async () => {
    const groupId = 'shared-group';
    const fileUri = 'viewer-sample.txt';
    await writeFile(join(tempDir, 'files', groupId, fileUri), '0123456789');

    const query = new URLSearchParams({ groupId, fileUri });
    const info = await expectRequest(200, `/files/info?${query}`, reader);
    expect(await info.json()).toMatchObject({ mimeType: 'text/plain', name: fileUri, size: 10 });

    const full = await expectRequest(200, `/files/download?${query}`, reader);
    expect(full.headers.get('content-type')).toContain('text/plain');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe('10');
    expect(full.headers.get('content-disposition')).toContain('viewer-sample.txt');
    expect(full.headers.get('cache-control')).toBe('private, max-age=300');
    expect(full.headers.get('vary')).toContain('Origin');
    expect(full.headers.get('vary')).toContain('Authorization');

    const viewerQuery = await fileViewerQuery(groupId, fileUri);
    const partial = await expectRequest(206, `/files/download?${viewerQuery}`, undefined, 'GET', undefined, {
      Range: 'bytes=3-6',
    });
    expect(partial.headers.get('content-range')).toBe('bytes 3-6/10');
    expect(partial.headers.get('cache-control')).toContain('no-store');
    expect(partial.headers.get('content-length')).toBe('4');
    expect(await partial.text()).toBe('3456');

    const unsatisfiable = await expectRequest(416, `/files/download?${viewerQuery}`, undefined, 'GET', undefined, {
      Range: 'bytes=99-',
    });
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10');

    const wrongFile = new URLSearchParams(viewerQuery);
    wrongFile.set('fileUri', 'other.txt');
    await expectRequest(401, `/files/download?${wrongFile}`);

    await writeFile(join(tempDir, 'storage', groupId, 'linked-media.jpg'), 'media content');
    const mediaTokenResponse = await expectRequest(201, `/gallery/photo/${linkedMediaId}/viewer-token`, owner, 'POST');
    const { token: mediaToken } = (await mediaTokenResponse.json()) as { token: string };
    expect(jwtService.verify(mediaToken)).not.toHaveProperty('email');
    expect(jwtService.verify(mediaToken)).not.toHaveProperty('role');
    const media = await expectRequest(200, `/gallery/photo/${linkedMediaId}/file?viewerToken=${mediaToken}`);
    expect(media.headers.get('cache-control')).toContain('no-store');
    expect(await media.text()).toBe('media content');
    await rm(join(tempDir, 'storage', groupId, 'linked-media.jpg'), { force: true });
  });

  it('lets only the owner control availability while preserving owner recovery access', async () => {
    const groupId = 'shared-group';
    const fileUri = 'availability-sample.txt';
    await writeFile(join(tempDir, 'files', groupId, fileUri), 'available content');

    const viewerQuery = await fileViewerQuery(groupId, fileUri);

    const initial = await expectRequest(200, '/server/state');
    expect(await initial.json()).toEqual({ disabled: false, serverName: 'Test SpaceSilo' });

    const counts = async () => ({
      users: await prisma.user.count(),
      sessions: await prisma.session.count(),
      groups: await prisma.group.count(),
    });
    const countsBefore = await counts();
    const settingsBefore = await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });

    const expectDenied = async (disabled: boolean) => {
      for (const account of [serverAdmin, reader]) {
        const denied = await expectRequest(403, '/server/state', account, 'PATCH', { disabled });
        expect(await denied.json()).toMatchObject({ message: 'api.commonForbidden' });
      }
    };
    await expectDenied(true);

    const disabling = await expectRequest(200, '/server/state', serverOwner, 'PATCH', { disabled: true });
    expect(await disabling.json()).toEqual({ disabled: true, serverName: 'Test SpaceSilo' });

    try {
      const publicState = await expectRequest(200, '/server/state');
      expect(await publicState.json()).toEqual({ disabled: true, serverName: 'Test SpaceSilo' });

      for (const path of ['/users/me', '/auth/sessions']) {
        for (const account of [serverAdmin, reader]) {
          const blocked = await expectRequest(503, path, account);
          expect(await blocked.json()).toMatchObject({ message: 'api.serverDisabled' });
        }
        await expectRequest(200, path, serverOwner);
      }
      await expectDenied(false);

      expect(await counts()).toEqual(countsBefore);
      expect((await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).maxUploadSize).toBe(
        settingsBefore.maxUploadSize
      );
      expect(await readFile(join(tempDir, 'files', groupId, fileUri), 'utf8')).toBe('available content');

      for (const account of [serverAdmin, reader]) {
        await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject(
          { status: 503, response: { message: 'api.serverDisabled' } }
        );
        await expect(authService.refresh({ refreshToken: account.refreshToken })).rejects.toMatchObject({
          status: 503,
          response: { message: 'api.serverDisabled' },
        });
      }

      await expect(
        authService.login({ email: serverOwner.user.email, password: 'test-password' })
      ).resolves.toMatchObject({ user: { id: serverOwner.user.id, role: 'owner' } });
      await expect(authService.refresh({ refreshToken: serverOwner.refreshToken })).resolves.toMatchObject({
        user: { id: serverOwner.user.id, role: 'owner' },
      });

      const viewer = await expectRequest(503, `/files/download?${viewerQuery}`);
      expect(await viewer.json()).toMatchObject({ message: 'api.serverDisabled' });
    } finally {
      const restored = await expectRequest(200, '/server/state', serverOwner, 'PATCH', { disabled: false });
      expect(await restored.json()).toEqual({ disabled: false, serverName: 'Test SpaceSilo' });
    }

    for (const account of [serverAdmin, reader]) {
      await expect(authService.refresh({ refreshToken: account.refreshToken })).resolves.toMatchObject({
        user: { id: account.user.id, role: account.user.role },
      });
    }
    const viewer = await expectRequest(200, `/files/download?${viewerQuery}`);
    expect(await viewer.text()).toBe('available content');
    await rm(join(tempDir, 'files', groupId, fileUri), { force: true });
  });

  it('keeps files and folders private in Trash and restores collisions without overwriting', async () => {
    const groupId = 'shared-group';
    const root = join(tempDir, 'files', groupId);
    const fileUri = 'recover-me.txt';
    await writeFile(join(root, fileUri), 'original');
    await expectRequest(400, '/files', editor, 'DELETE', { groupId, fileUri: '.' });
    await expectRequest(200, '/files', editor, 'DELETE', { groupId, fileUri });
    const file = await prisma.trashedFile.findFirstOrThrow({ where: { groupId, originalPath: fileUri } });
    expect(file).toMatchObject({ deletedBy: editor.user.id, deletedAt: expect.any(Date), isDirectory: false });
    expect(await (await expectRequest(200, '/files/search?query=recover-me', editor)).json()).toEqual([]);
    const listing = await expectRequest(201, '/files/all', editor, 'POST', { items: [{ groupId, path: '' }] });
    expect(await listing.json()).not.toContainEqual(expect.objectContaining({ name: fileUri }));
    const scope = { groupIds: [groupId], section: 'files', skip: 0 };
    const hidden = await expectRequest(201, '/trash/page', outsider, 'POST', scope);
    expect(await hidden.json()).toEqual({ counts: [], items: [] });
    const page = await expectRequest(201, '/trash/page', reader, 'POST', scope);
    expect((await page.json()).items).toContainEqual(expect.objectContaining({ id: file.id, name: fileUri }));
    await writeFile(join(root, fileUri), 'replacement');
    const restore = { groupIds: [groupId], ids: [file.id], kind: 'file', action: 'restore' };
    await expectRequest(403, '/trash', reader, 'PATCH', restore);
    const restored = await expectRequest(200, '/trash', editor, 'PATCH', restore);
    expect(await restored.json()).toMatchObject({ count: 1, renamed: 1 });
    expect(await readFile(join(root, fileUri), 'utf8')).toBe('replacement');
    expect(await readFile(join(root, 'recover-me (1).txt'), 'utf8')).toBe('original');

    await mkdir(join(root, 'folder-trash'));
    await writeFile(join(root, 'folder-trash', 'nested.txt'), 'nested');
    await expectRequest(200, '/files', editor, 'DELETE', { groupId, fileUri: 'folder-trash' });
    const folder = await prisma.trashedFile.findFirstOrThrow({ where: { groupId, originalPath: 'folder-trash' } });
    const stored = join(tempDir, 'files', '_trash', groupId, folder.id);
    expect(await readFile(join(stored, 'nested.txt'), 'utf8')).toBe('nested');
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: [], action: 'purge' });
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: undefined, action: 'purge' });
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: 'all', groupIds: [], action: 'purge' });
    await expectRequest(403, '/trash', reader, 'PATCH', { ...restore, ids: 'all', action: 'purge' });
    expect(await readFile(join(stored, 'nested.txt'), 'utf8')).toBe('nested');
    await expectRequest(200, '/trash', editor, 'PATCH', { ...restore, ids: [folder.id], action: 'purge' });
    await expect(lstat(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await prisma.trashedFile.findUnique({ where: { id: folder.id } })).toBeNull();
  });

  it('previews a specific trashed file even after its original path is reused', async () => {
    const groupId = 'shared-group';
    const fileUri = 'trashed-preview.txt';
    const livePath = join(tempDir, 'files', groupId, fileUri);
    await writeFile(livePath, 'original');
    await expectRequest(200, '/files', editor, 'DELETE', { groupId, fileUri });
    await writeFile(livePath, 'replacement');
    const entry = await prisma.trashedFile.findFirstOrThrow({ where: { groupId, originalPath: fileUri } });
    const target = { groupId, fileUri, trashId: entry.id };
    const query = new URLSearchParams(target);
    const info = await expectRequest(200, '/files/info?' + query, reader);
    expect(await info.json()).toMatchObject({ name: fileUri, uri: fileUri, mimeType: 'text/plain', size: 8 });
    await expectRequest(401, '/files/download?' + query, outsider);
    await expectRequest(404, '/files/viewer-token', reader, 'POST', { ...target, fileUri: 'other.txt' });
    await expectRequest(400, '/files', editor, 'DELETE', target);
    const download = await expectRequest(200, '/files/download?' + query, reader);
    expect(await download.text()).toBe('original');
    expect(download.headers.get('content-disposition')).toContain(fileUri);
    expect(download.headers.get('content-type')).toContain('text/plain');
    const tokenResponse = await expectRequest(201, '/files/viewer-token', reader, 'POST', target);
    const { token } = await tokenResponse.json();
    query.set('viewerToken', token);
    const partial = await expectRequest(206, '/files/download?' + query, undefined, 'GET', undefined, {
      Range: 'bytes=1-3',
    });
    expect(await partial.text()).toBe('rig');
    const liveQuery = await fileViewerQuery(groupId, fileUri);
    liveQuery.set('trashId', entry.id);
    await expectRequest(401, '/files/download?' + liveQuery);
    const wrongTarget = new URLSearchParams(query);
    wrongTarget.delete('trashId');
    await expectRequest(401, '/files/download?' + wrongTarget);
    await expectRequest(200, '/trash', editor, 'PATCH', {
      groupIds: [groupId],
      kind: 'file',
      action: 'restore',
      ids: [entry.id],
    });
    await expectRequest(404, '/files/download?' + query);
    expect(await readFile(livePath, 'utf8')).toBe('replacement');
  });

  it('pages albums and photos together and purges only the selected trashed album', async () => {
    const deletedAt = new Date();
    const album = await createAlbum('mixed-trash', { deletedAt });
    const photo = await createGalleryMedia('mixed-trash', { deletedAt });
    const groupIds = ['shared-group'];
    const page = async (skip: number) =>
      (
        await expectRequest(201, '/trash/page', reader, 'POST', {
          section: 'photos',
          groupIds,
          skip,
          take: 1,
        })
      ).json();
    expect((await page(0)).items).toMatchObject([
      { kind: 'album', id: album.id, gallery: { type: 'album', name: album.name } },
    ]);
    expect((await page(1)).items).toMatchObject([
      {
        kind: 'photo',
        id: photo.id,
        gallery: { type: 'photo', imagePath: '/api/gallery/photo/' + photo.id + '/file' },
      },
    ]);
    const purge = { kind: 'album', action: 'purge', ids: [album.id], groupIds };
    await expectRequest(403, '/trash', editor, 'PATCH', purge);
    await expectRequest(200, '/trash', groupAdmin, 'PATCH', purge);
    expect((await page(0)).items).toMatchObject([{ id: photo.id }]);
    await expectRequest(200, '/trash', groupAdmin, 'PATCH', { ...purge, kind: 'photo', ids: 'all' });
    expect((await page(0)).items).toEqual([]);
  });

  it('restores nested albums in parent order', async () => {
    const deletedAt = new Date();
    const parent = await createAlbum('parent-trash', { deletedAt });
    const child = await createAlbum('child-trash', { parentId: parent.id, deletedAt });
    const ids = [child.id, parent.id];
    const action = { groupIds: ['shared-group'], kind: 'album', ids, action: 'restore' };
    await expectRequest(200, '/trash', editor, 'PATCH', action);
    expect(await prisma.album.findUnique({ where: { id: child.id } })).toMatchObject({
      deletedAt: null,
      parentId: parent.id,
    });
    await removeAlbums(ids);
  });

  it('searches and pages active notes and purges beyond the first Trash page', async () => {
    const groupId = 'shared-group';
    const data = { groupId, ownerId: owner.user.id };
    const first = await prisma.note.create({ data: { ...data, title: 'Find-Here', content: 'first', pinned: true } });
    const second = await prisma.note.create({ data: { ...data, content: 'find-here too' } });
    const url = '/notes?groupIds=shared-group&query=FIND-HERE&take=1';
    expect(await (await expectRequest(200, url, reader)).json()).toMatchObject([{ id: first.id }]);
    expect(await (await expectRequest(200, url + '&skip=1', reader)).json()).toMatchObject([{ id: second.id }]);
    await prisma.note.createMany({
      data: Array.from({ length: 1001 }, () => ({ ...data, deletedAt: new Date(), content: 'find-here' })),
    });
    expect(await (await expectRequest(200, url + '&skip=2', reader)).json()).toEqual([]);
    const unrelated = await prisma.note.create({
      data: { ...data, groupId: 'personal-editor', content: 'separate', deletedAt: new Date() },
    });
    const page = await expectRequest(201, '/trash/page', reader, 'POST', {
      section: 'notes',
      groupIds: [groupId],
      skip: 1000,
      take: 10,
    });
    expect((await page.json()).items).toHaveLength(1);
    await expectRequest(200, '/trash', groupAdmin, 'PATCH', {
      kind: 'note',
      action: 'purge',
      groupIds: [groupId],
      ids: 'all',
    });
    expect(await prisma.note.count({ where: { groupId, deletedAt: { not: null } } })).toBe(0);
    expect(await prisma.note.findUnique({ where: { id: unrelated.id } })).not.toBeNull();
    await prisma.note.delete({ where: { id: unrelated.id } });
    await expectRequest(200, '/notes/' + first.id, reader);
    await prisma.note.deleteMany({ where: { id: { in: [first.id, second.id] } } });
  });

  it('applies read, edit, admin, and owner levels to notes', async () => {
    const createNote = (account: Account, content: string) =>
      request('/notes', account, 'POST', { groupId: 'shared-group', content });
    const updateNote = (account: Account, id: string, updatedAt: string) =>
      request(`/notes/${id}`, account, 'PATCH', { content: 'Updated', updatedAt });

    await expectRequest(200, `/notes/${noteId}`, reader);
    await expectRequest(401, `/notes/${noteId}`, outsider);
    await expectStatus(403, updateNote(reader, noteId, noteUpdatedAt));
    await expectStatus(200, updateNote(editor, noteId, noteUpdatedAt));
    for (const account of [reader, outsider]) {
      await expectStatus(403, createNote(account, 'Unauthorized note'));
    }

    const editorNote = await createNote(editor, 'Editor matrix note');
    expect(editorNote.status).toBe(201);
    const { id, updatedAt } = (await editorNote.json()) as { id: string; updatedAt: string };
    await expectStatus(200, updateNote(editor, id, updatedAt));
    await expectRequest(403, '/notes/' + id, reader, 'DELETE');
    await expectRequest(200, '/notes/' + id, editor, 'DELETE');
    await expectRequest(404, '/notes/' + id, reader);
    await expectStatus(404, updateNote(editor, id, updatedAt));
    const preview = '/notes/' + id + '/trash';
    await expectRequest(401, preview, outsider);
    expect(await (await expectRequest(200, preview, reader)).json()).toMatchObject({
      id,
      content: 'Updated',
      deletedAt: expect.any(String),
    });
    const action = { groupIds: ['shared-group'], kind: 'note', ids: [id], action: 'restore' };
    await expectRequest(403, '/trash', reader, 'PATCH', action);
    await expectRequest(403, '/trash', editor, 'PATCH', { ...action, action: 'purge' });
    await expectRequest(200, '/trash', editor, 'PATCH', action);
    await expectRequest(200, '/notes/' + id, reader);
    await expectRequest(404, preview, reader);
    await expectRequest(200, `/notes/${id}`, groupAdmin, 'DELETE');
    await expectRequest(200, '/trash', groupAdmin, 'PATCH', { ...action, action: 'purge' });
    expect(await prisma.note.findUnique({ where: { id } })).toBeNull();
    await expectStatus(201, createNote(groupAdmin, 'Admin matrix note'));
    await expectStatus(201, createNote(owner, 'Owner matrix note'));
  });

  it('stores note pins and colors and rejects stale writes', async () => {
    const created = await expectRequest(201, '/notes', editor, 'POST', {
      groupId: 'shared-group',
      content: 'Pinned checklist',
      color: '#123456',
      pinned: true,
    });
    const note = (await created.json()) as {
      id: string;
      color: string | null;
      pinned: boolean;
      updatedAt: string;
    };
    expect(note).toMatchObject({ color: '#123456', pinned: true });

    const updated = await expectRequest(200, `/notes/${note.id}`, editor, 'PATCH', {
      content: 'Updated checklist',
      color: null,
      updatedAt: note.updatedAt,
    });
    expect(await updated.json()).toMatchObject({ color: null, pinned: true, content: 'Updated checklist' });

    const stale = await expectRequest(409, `/notes/${note.id}`, editor, 'PATCH', {
      content: 'Stale checklist',
      updatedAt: note.updatedAt,
    });
    expect(await stale.json()).toMatchObject({ statusCode: 409, message: 'api.notesStaleUpdate' });

    const notes = await expectRequest(200, '/notes', editor);
    expect(((await notes.json()) as Array<{ id: string }>)[0]?.id).toBe(note.id);

    await expectRequest(400, '/notes', editor, 'POST', {
      groupId: 'shared-group',
      content: 'Invalid color',
      color: 'not-a-color',
    });
  });

  it('uses group access for linked albums and media', async () => {
    await expectRequest(200, `/gallery/album/${linkedAlbumId}`, reader);
    await expectRequest(200, `/gallery/photo/${linkedMediaId}`, reader);
    await expectRequest(401, `/gallery/photo/${linkedMediaId}`, outsider);
    await expectRequest(403, `/gallery/album/${linkedAlbumId}`, reader, 'PATCH', { name: 'Reader change' });
    await expectRequest(200, `/gallery/album/${linkedAlbumId}`, editor, 'PATCH', { name: 'Editor change' });
    await expectRequest(403, '/gallery/photo/trash', reader, 'PATCH', { photoIds: [linkedMediaId] });
    await expectRequest(200, '/gallery/photo/trash', editor, 'PATCH', { photoIds: [linkedMediaId] });
    await expectRequest(200, '/gallery/photo/restore', groupAdmin, 'PATCH', { photoIds: [linkedMediaId] });
  });

  it('rejects the entire photo selection if one group is unavailable for editing', async () => {
    const photos = await Promise.all([
      createGalleryMedia('bulk-first'),
      createGalleryMedia('bulk-second'),
      createGalleryMedia('bulk-private', { groupId: 'personal-owner' }),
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

  it('supports album trash actions, recursive deletion, and restore fallback', async () => {
    async function listAlbumIds(query = '') {
      const response = await expectRequest(200, '/gallery/album' + query, reader);
      const albums: { id: string }[] = await response.json();
      return albums.map((album) => album.id);
    }

    async function createAlbumWithPhoto(name: string, stemKey: string, parentId: string, capturedAt: string) {
      const album = await createAlbum(name, { parentId, capturedAt });
      const media = await createGalleryMedia(stemKey, { capturedAt, albums: { connect: { id: album.id } } });
      return { album, media };
    }

    const moveParent = await createAlbum('SPA-30 move parent', { capturedAt: '2024-01-01T00:00:00.000Z' });
    const { album: moveTarget, media: moveTargetMedia } = await createAlbumWithPhoto(
      'SPA-30 move target',
      'spa30-move-target',
      moveParent.id,
      '2024-06-15T00:00:00.000Z'
    );
    const { album: moveChild, media: moveChildMedia } = await createAlbumWithPhoto(
      'SPA-30 move child',
      'spa30-move-child',
      moveTarget.id,
      '2024-05-15T00:00:00.000Z'
    );
    const recursiveGrandparent = await createAlbum('SPA-30 recursive grandparent');
    const { album: recursiveRoot, media: recursiveRootMedia } = await createAlbumWithPhoto(
      'SPA-30 recursive root',
      'spa30-recursive-root',
      recursiveGrandparent.id,
      '2024-04-30T00:00:00.000Z'
    );
    const { album: recursiveDescendant, media: recursiveDescendantMedia } = await createAlbumWithPhoto(
      'SPA-30 recursive descendant',
      'spa30-recursive-descendant',
      recursiveRoot.id,
      '2024-04-15T00:00:00.000Z'
    );

    const albumIds = [
      moveParent.id,
      moveTarget.id,
      moveChild.id,
      recursiveGrandparent.id,
      recursiveRoot.id,
      recursiveDescendant.id,
    ];
    const mediaIds = [moveTargetMedia.id, moveChildMedia.id, recursiveRootMedia.id, recursiveDescendantMedia.id];

    try {
      const details = await expectRequest(200, '/gallery/album/' + moveTarget.id, reader);
      expect(await details.json()).toMatchObject({
        photoIds: [moveTargetMedia.id],
        photoCount: 1,
        subalbumIds: [moveChild.id],
        subalbumCount: 1,
      });
      await expectRequest(403, `/gallery/album/${moveTarget.id}`, reader, 'DELETE', {
        childAction: 'move-to-parent',
      });
      await expectRequest(200, `/gallery/album/${moveTarget.id}`, editor, 'DELETE', {
        childAction: 'move-to-parent',
      });

      const trashedMoveTarget = await prisma.album.findUniqueOrThrow({
        where: { id: moveTarget.id },
        include: { media: { select: { id: true } }, subalbums: { select: { id: true } } },
      });
      expect(trashedMoveTarget.deletedAt).toBeInstanceOf(Date);
      expect(trashedMoveTarget.media).toEqual([]);
      expect(trashedMoveTarget.subalbums).toEqual([]);

      const activeMoveChild = await prisma.album.findUniqueOrThrow({ where: { id: moveChild.id } });
      expect(activeMoveChild.deletedAt).toBeNull();
      expect(activeMoveChild.parentId).toBe(moveParent.id);

      expect((await prisma.media.findUniqueOrThrow({ where: { id: moveTargetMedia.id } })).deletedAt).toBeNull();
      expect((await prisma.media.findUniqueOrThrow({ where: { id: moveChildMedia.id } })).deletedAt).toBeNull();

      const recomputedMoveParent = await prisma.album.findUniqueOrThrow({ where: { id: moveParent.id } });
      expect(recomputedMoveParent.capturedAt).toEqual(new Date('2024-05-15T00:00:00.000Z'));

      await expectRequest(200, `/gallery/album/${recursiveRoot.id}`, editor, 'DELETE', {
        childAction: 'delete-recursively',
      });

      for (const album of [recursiveRoot, recursiveDescendant]) {
        const trashed = await prisma.album.findUniqueOrThrow({
          where: { id: album.id },
          include: { media: { select: { id: true } } },
        });
        expect(trashed.deletedAt).toBeInstanceOf(Date);
        expect(trashed.media).toEqual([]);
      }
      for (const media of [recursiveRootMedia, recursiveDescendantMedia]) {
        expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).deletedAt).toBeNull();
      }

      const trashIds = await listAlbumIds('?trash=true');
      expect(trashIds).toEqual(expect.arrayContaining([moveTarget.id, recursiveRoot.id, recursiveDescendant.id]));
      expect(trashIds).not.toContain(moveParent.id);
      expect(trashIds).not.toContain(moveChild.id);
      expect(trashIds).not.toContain(recursiveGrandparent.id);

      const activeIds = await listAlbumIds();
      expect(activeIds).not.toContain(moveTarget.id);
      expect(activeIds).not.toContain(recursiveRoot.id);
      expect(activeIds).not.toContain(recursiveDescendant.id);
      expect(activeIds).toContain(moveChild.id);

      for (const [album, parent] of [
        [moveTarget, moveParent],
        [recursiveDescendant, recursiveGrandparent],
        [recursiveRoot, recursiveGrandparent],
      ]) {
        await expectRequest(200, `/gallery/album/${album.id}/restore`, editor, 'PATCH');
        expect(await prisma.album.findUniqueOrThrow({ where: { id: album.id } })).toMatchObject({
          deletedAt: null,
          parentId: parent.id,
        });
      }

      const finalTrashIds = await listAlbumIds('?trash=true');
      const finalActiveIds = await listAlbumIds();
      for (const { id } of [moveTarget, recursiveRoot, recursiveDescendant]) {
        expect(finalTrashIds).not.toContain(id);
        expect(finalActiveIds).toContain(id);
      }
    } finally {
      await removeAlbums(albumIds);
      await prisma.media.deleteMany({ where: { id: { in: mediaIds } } });
    }
  });

  it('stores gallery uploads in the selected group reserved date path', async () => {
    await expectStatus(
      403,
      uploadGalleryFile(reader, 'reader.jpg', 'reader data', {
        groupId: 'shared-group',
        capturedAt: '2024-05-06T12:00:00.000Z',
      })
    );

    const uploaded = await expectStatus(
      201,
      uploadGalleryFile(editor, 'holiday.cr2', 'group upload data', {
        groupId: 'shared-group',
        capturedAt: '2024-05-06T12:00:00.000Z',
      })
    );
    const result = (await uploaded.json()) as { id: string; groupId: string };
    const sidecar = await expectStatus(
      201,
      uploadGalleryFile(editor, 'holiday.cr2.xmp', 'group sidecar data', {
        groupId: 'shared-group',
      })
    );
    expect(((await sidecar.json()) as { id: string }).id).toBe(result.id);

    const media = await prisma.media.findUniqueOrThrow({ where: { id: result.id }, include: { files: true } });
    expect(result.groupId).toBe('shared-group');
    expect(media.groupId).toBe('shared-group');
    expect(media.path).toBe('shared-group/_media/2024/05/holiday.cr2');
    expect(media.files.map((file) => file.path)).toEqual([
      'shared-group/_media/2024/05/holiday.cr2',
      'shared-group/_media/2024/05/holiday.cr2.xmp',
    ]);
    expect(
      await readFile(join(tempDir, 'storage', 'shared-group', '_media', '2024', '05', 'holiday.cr2'), 'utf8')
    ).toBe('group upload data');

    const derivativeImage = await sharp({
      create: { width: 1921, height: 1081, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .jpeg()
      .toBuffer();
    const derivativeUpload = await expectStatus(
      201,
      uploadGalleryFile(editor, 'derivative-layout.jpg', derivativeImage, {
        groupId: 'shared-group',
        capturedAt: '2024-05-07T12:00:00.000Z',
      })
    );
    const derivativeMedia = await prisma.media.findUniqueOrThrow({
      where: { id: ((await derivativeUpload.json()) as { id: string }).id },
      select: { hash: true, thumbnailPath: true },
    });
    const derivativeName = `${derivativeMedia.hash.slice(0, 16)}.jpg`;
    expect(derivativeMedia.thumbnailPath).toBe(`thumbnails/shared-group/2024/05/${derivativeName}`);
    expect(
      (await lstat(join(tempDir, 'appdata', 'thumbnails', 'shared-group', '2024', '05', derivativeName))).isFile()
    ).toBe(true);
    expect(
      (
        await lstat(
          join(tempDir, 'appdata', 'previews', 'shared-group', '2024', '05', derivativeName.replace('.jpg', '.preview'))
        )
      ).isFile()
    ).toBe(true);

    const info = await expectRequest(200, `/gallery/photo/${result.id}/info`, reader);
    const infoBody = (await info.json()) as { groupId: string; groupName: string; files: { path: string }[] };
    expect(infoBody).toMatchObject({ groupId: 'shared-group', groupName: 'Shared' });
    expect(infoBody.files[0]?.path).toBe(media.path);
    expect(infoBody.files[0]?.path).not.toContain(tempDir);
  });

  it('defaults uploads to the personal group and scopes exact deduplication by group', async () => {
    const personalGroup = await prisma.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });
    const content = 'same content in two groups';
    const shared = await uploadGalleryFile(owner, 'shared-copy.bin', content, {
      groupId: 'shared-group',
      capturedAt: '2024-06-01T00:00:00.000Z',
    });
    const personal = await uploadGalleryFile(owner, 'personal-copy.bin', content, {
      capturedAt: '2024-06-01T00:00:00.000Z',
    });

    expect(shared.status).toBe(201);
    expect(personal.status).toBe(201);
    const sharedResult = (await shared.json()) as { id: string; groupId: string };
    const personalResult = (await personal.json()) as { id: string; groupId: string };
    expect(sharedResult.groupId).toBe('shared-group');
    expect(personalResult.groupId).toBe(personalGroup.id);
    expect(sharedResult.id).not.toBe(personalResult.id);
    expect(
      await prisma.mediaFile.count({
        where: { hash: createHash('sha256').update(content).digest('hex') },
      })
    ).toBe(2);
  });

  it('keeps albums and their media in one group', async () => {
    const personalPhoto = await prisma.media.findFirstOrThrow({
      where: { ownerId: owner.user.id, group: { personal: true } },
      select: { id: true },
    });

    await expectRequest(403, '/gallery/album', reader, 'POST', {
      name: 'Reader album',
      groupId: 'shared-group',
    });

    const created = await expectRequest(201, '/gallery/album', editor, 'POST', {
      name: 'Editor album',
      groupId: 'shared-group',
      photoIds: [linkedMediaId],
    });
    const album = (await created.json()) as { groupId: string; groupName: string };
    expect(album).toMatchObject({ groupId: 'shared-group', groupName: 'Shared' });

    await expectRequest(400, '/gallery/album', owner, 'POST', {
      name: 'Mixed album',
      groupId: 'shared-group',
      photoIds: [personalPhoto.id],
    });
  });

  it('supports same-group album parent moves and rejects unsafe moves', async () => {
    const crossGroup = await prisma.group.create({
      data: {
        id: 'spa91-cross-group',
        name: 'SPA-91 Cross',
        ownerId: owner.user.id,
        members: {
          create: {
            userId: editor.user.id,
            access: 'edit',
          },
        },
      },
    });
    const firstParent = await createAlbum('SPA-91 first parent');
    const secondParent = await createAlbum('SPA-91 second parent');
    const targetAlbum = await createAlbum('SPA-91 target');
    const descendant = await createAlbum('SPA-91 descendant', { parentId: targetAlbum.id });
    const crossGroupParent = await createAlbum('SPA-91 cross parent', { groupId: crossGroup.id });
    const preservedMedia = await createGalleryMedia('spa91-preserved', {
      capturedAt: '2025-01-15T12:00:00.000Z',
      albums: { connect: { id: targetAlbum.id } },
    });
    const albumIds = [firstParent.id, secondParent.id, targetAlbum.id, descendant.id, crossGroupParent.id];
    const moveAlbum = (parentId: string, account = editor) =>
      request(`/gallery/album/${targetAlbum.id}`, account, 'PATCH', { parentId });
    const getTarget = () => prisma.album.findUniqueOrThrow({ where: { id: targetAlbum.id } });

    try {
      await expectStatus(403, moveAlbum(firstParent.id, reader));
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expectStatus(200, moveAlbum(firstParent.id));
        expect((await getTarget()).parentId).toBe(firstParent.id);
      }
      for (const unsafeParent of [targetAlbum, descendant, crossGroupParent]) {
        await expectStatus(400, moveAlbum(unsafeParent.id));
      }
      await expectStatus(200, moveAlbum(secondParent.id));
      expect((await getTarget()).parentId).toBe(secondParent.id);

      await expectRequest(200, `/gallery/album/${targetAlbum.id}`, editor, 'DELETE', { childAction: 'move-to-parent' });

      const trashedTarget = await prisma.album.findUniqueOrThrow({
        where: { id: targetAlbum.id },
        include: { media: { select: { id: true } } },
      });
      const movedDescendant = await prisma.album.findUniqueOrThrow({
        where: { id: descendant.id },
      });
      const originalMedia = await prisma.media.findUniqueOrThrow({
        where: { id: preservedMedia.id },
      });
      expect(trashedTarget.deletedAt).toBeInstanceOf(Date);
      expect(trashedTarget.media).toEqual([]);
      expect(movedDescendant.deletedAt).toBeNull();
      expect(movedDescendant.parentId).toBe(secondParent.id);
      expect(originalMedia.deletedAt).toBeNull();
    } finally {
      await removeAlbums(albumIds);
      await prisma.media.deleteMany({ where: { id: preservedMedia.id } });
      await prisma.group.delete({ where: { id: crossGroup.id } });
    }
  });

  it('permanently removes only trashed albums in admin-accessible groups', async () => {
    const group = await prisma.group.create({
      data: {
        id: 'spa91-purge-group',
        name: 'SPA-91 Purge',
        ownerId: owner.user.id,
        members: {
          create: {
            userId: editor.user.id,
            access: 'edit',
          },
        },
      },
    });
    const activeAlbum = await createAlbum('SPA-91 active album', { groupId: group.id });
    const trash = { groupId: group.id, deletedAt: '2025-01-02T00:00:00.000Z' };
    const trashedParent = await createAlbum('SPA-91 trashed parent', trash);
    const trashedChild = await createAlbum('SPA-91 trashed child', { ...trash, parentId: trashedParent.id });
    const preservedMedia = await createGalleryMedia('spa91-purge-preserved', {
      groupId: group.id,
      albums: { connect: { id: trashedChild.id } },
    });

    try {
      const editorResponse = await expectRequest(200, '/gallery/album/trash', editor, 'DELETE', {
        groupIds: [group.id],
      });
      expect(await editorResponse.json()).toMatchObject({ count: 0, albumIds: [] });

      const removed = await expectRequest(200, '/gallery/album/trash', owner, 'DELETE', {
        groupIds: [group.id],
      });
      expect(await removed.json()).toMatchObject({
        action: 'delete-permanently',
        count: 2,
      });
      expect((await prisma.album.findMany({ where: { id: { in: [trashedParent.id, trashedChild.id] } } })).length).toBe(
        0
      );
      expect(await prisma.album.findUnique({ where: { id: activeAlbum.id } })).not.toBeNull();
      expect(await prisma.media.findUnique({ where: { id: preservedMedia.id } })).not.toBeNull();

      const repeated = await expectRequest(200, '/gallery/album/trash', owner, 'DELETE', {
        groupIds: [group.id],
      });
      expect(await repeated.json()).toMatchObject({ count: 0, albumIds: [] });
    } finally {
      await prisma.album.deleteMany({ where: { groupId: group.id } });
      await prisma.media.deleteMany({ where: { id: preservedMedia.id } });
      await prisma.group.delete({ where: { id: group.id } });
    }
  });

  it('removes only requested album membership and refreshes album metadata', async () => {
    const personalGroup = await prisma.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });
    const newestDate = new Date('2025-05-10T12:00:00.000Z');
    const olderDate = new Date('2024-02-10T12:00:00.000Z');
    const removedPhoto = await prisma.media.create({
      data: {
        url: '',
        path: 'shared-group/spa89-newest.jpg',
        thumbnailPath: 'shared-group/spa89-newest.jpg',
        hash: 'spa89-newest-hash',
        stemKey: 'spa89-newest',
        capturedAt: newestDate,
        ownerId: owner.user.id,
        groupId: 'shared-group',
        files: {
          create: [
            {
              originalName: 'spa89-newest.jpg',
              path: 'shared-group/spa89-newest.jpg',
              hash: 'spa89-newest-main',
              size: 1,
              displayable: true,
            },
            {
              originalName: 'spa89-newest.xmp',
              path: 'shared-group/spa89-newest.xmp',
              hash: 'spa89-newest-sidecar',
              size: 1,
              displayable: false,
            },
          ],
        },
      },
      include: { files: { select: { id: true } } },
    });
    const retainedPhoto = await createGalleryMedia('spa89-retained', {
      thumbnailPath: 'shared-group/spa89-retained.jpg',
      capturedAt: olderDate,
    });
    const personalPhoto = await createGalleryMedia('spa89-private', {
      capturedAt: olderDate,
      groupId: personalGroup.id,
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
      await expectRequest(403, `/gallery/album/${targetAlbum.id}/photos`, reader, 'DELETE', {
        photoIds: [removedPhoto.id],
      });
      await expectRequest(403, `/gallery/album/${targetAlbum.id}/photos`, outsider, 'DELETE', {
        photoIds: [removedPhoto.id],
      });
      await expectRequest(400, `/gallery/album/${targetAlbum.id}/photos`, editor, 'DELETE', {
        photoIds: [personalPhoto.id],
      });

      await expectRequest(400, `/gallery/album/${targetAlbum.id}/photos`, editor, 'DELETE', {
        photoIds: [removedPhoto.id, 'missing-photo'],
      });
      expect(
        (
          await prisma.album.findUniqueOrThrow({
            where: { id: targetAlbum.id },
            select: { media: { select: { id: true } } },
          })
        ).media
      ).toHaveLength(2);

      const flattenedResponse = await expectRequest(
        200,
        `/gallery?parentAlbumId=${parentAlbum.id}&viewMode=photos-only`,
        reader
      );
      const flattened = (await flattenedResponse.json()) as {
        items: { id: string; parentAlbumId?: string | null }[];
      };
      expect(flattened.items.find(({ id }) => id === removedPhoto.id)?.parentAlbumId).toBeUndefined();

      const directResponse = await expectRequest(
        200,
        `/gallery?parentAlbumId=${targetAlbum.id}&viewMode=photos-only`,
        reader
      );
      const direct = (await directResponse.json()) as {
        items: { id: string; parentAlbumId?: string | null }[];
      };
      expect(direct.items.find(({ id }) => id === removedPhoto.id)?.parentAlbumId).toBe(targetAlbum.id);

      const removed = await expectRequest(200, `/gallery/album/${targetAlbum.id}/photos`, editor, 'DELETE', {
        photoIds: [removedPhoto.id, removedPhoto.id],
      });
      const removedBody = (await removed.json()) as { updatedAt: string; photoIds: string[]; photoCount: number };
      expect(removedBody).toMatchObject({
        id: targetAlbum.id,
        photoIds: [retainedPhoto.id],
        photoCount: 1,
      });

      const repeated = await expectRequest(200, `/gallery/album/${targetAlbum.id}/photos`, editor, 'DELETE', {
        photoIds: [removedPhoto.id],
      });
      expect(await repeated.json()).toMatchObject({
        updatedAt: removedBody.updatedAt,
        photoIds: [retainedPhoto.id],
        photoCount: 1,
      });

      const updatedTarget = await prisma.album.findUniqueOrThrow({
        where: { id: targetAlbum.id },
        include: { media: { select: { id: true } } },
      });
      const updatedParent = await prisma.album.findUniqueOrThrow({ where: { id: parentAlbum.id } });
      const preservedOtherAlbum = await prisma.album.findUniqueOrThrow({
        where: { id: otherAlbum.id },
        include: { media: { select: { id: true } } },
      });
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

      const galleryResponse = await expectRequest(
        200,
        `/gallery?parentAlbumId=${parentAlbum.id}&viewMode=albums-only`,
        reader
      );
      const gallery = (await galleryResponse.json()) as {
        items: { id: string; thumbnailPath?: string; photoCount?: number }[];
      };
      expect(gallery.items.find(({ id }) => id === targetAlbum.id)).toMatchObject({
        photoCount: 1,
        thumbnailPath: `/api/gallery/photo/${retainedPhoto.id}/thumbnail`,
      });

      const emptied = await expectRequest(200, `/gallery/album/${targetAlbum.id}/photos`, editor, 'DELETE', {
        photoIds: [retainedPhoto.id],
      });
      expect(await emptied.json()).toMatchObject({
        photoIds: [],
        photoCount: 0,
        capturedAt: null,
      });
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

  it('scans only known group roots and reports reserved or unknown roots', async () => {
    const groupRoot = join(tempDir, 'storage', 'shared-group', 'collection', 'nested');
    const backupRoot = join(tempDir, 'storage', '_backups', 'source', 'photos');
    const unknownRoot = join(tempDir, 'storage', 'unknown-root');
    await Promise.all([
      mkdir(groupRoot, { recursive: true }),
      mkdir(backupRoot, { recursive: true }),
      mkdir(unknownRoot, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(groupRoot, 'scan-photo.bin'), 'scanned group data'),
      writeFile(join(groupRoot, 'sidecar-photo.jpg'), 'image data'),
      writeFile(join(groupRoot, 'sidecar-photo.jpg.xmp'), 'sidecar data'),
      writeFile(join(backupRoot, 'private-backup.bin'), 'reserved backup data'),
      writeFile(join(unknownRoot, 'unknown.bin'), 'unknown data'),
    ]);

    await expectRequest(403, '/gallery/scan', editor, 'POST');
    await expectRequest(403, '/gallery/scan/status', editor);
    const report = await scanGallery();
    expect(report.status).toBe('completed');
    expect(report.reservedRoots).toEqual(expect.arrayContaining(['_backups']));
    expect(report.unknownRoots).toContain('unknown-root');
    expect(report).not.toHaveProperty('scannedImages');
    expect(report).not.toHaveProperty('addedImages');
    expect(report).not.toHaveProperty('skippedPaths');
    expect(report).not.toHaveProperty('failedPaths');
    expect(report.failedFiles).toBe(0);
    expect(report.filesSeen).toBeGreaterThan(0);
    expect(report.sidecarFiles).toBeGreaterThan(0);
    expect(report.imageFiles + report.sidecarFiles + report.otherFiles).toBe(report.filesSeen);

    const indexed = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/nested/scan-photo.bin' },
      include: { media: true },
    });
    const scannedMediaId = indexed.media.id;
    expect(indexed.media.groupId).toBe('shared-group');
    expect(indexed.media.stemKey).toBe('collection/nested/scan-photo');
    expect(
      await prisma.mediaFile.findFirst({
        where: { path: { startsWith: '_backups' } },
      })
    ).toBeNull();

    await prisma.album.update({
      where: { id: linkedAlbumId },
      data: { media: { connect: { id: scannedMediaId } } },
    });
    const movedPath = join(tempDir, 'storage', 'shared-group', 'collection', 'scan-photo.bin');
    await rename(join(groupRoot, 'scan-photo.bin'), movedPath);

    const movedReport = await scanGallery();
    expect(movedReport.movedFiles).toBeGreaterThan(0);
    const moved = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(moved.mediaId).toBe(scannedMediaId);
    const preservedAlbum = await prisma.album.findUniqueOrThrow({
      where: { id: linkedAlbumId },
      include: { media: { where: { id: scannedMediaId }, select: { id: true } } },
    });
    expect(preservedAlbum.media).toEqual([{ id: scannedMediaId }]);

    await prisma.mediaFile.deleteMany({ where: { mediaId: scannedMediaId } });
    const rebuiltReport = await scanGallery();
    expect(rebuiltReport.movedFiles).toBeGreaterThan(0);
    const rebuilt = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(rebuilt.mediaId).toBe(scannedMediaId);

    const incrementalReport = await scanGallery();
    expect(incrementalReport.skippedFiles).toBeGreaterThan(0);

    await writeFile(movedPath, 'changed scanned group data with a different size');
    const changedReport = await scanGallery();
    expect(changedReport.indexedFiles).toBeGreaterThan(0);
    const changed = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(changed.mediaId).toBe(scannedMediaId);
    expect(changed.hash).toBe(
      createHash('sha256').update('changed scanned group data with a different size').digest('hex')
    );

    await rm(movedPath, { force: true });
    await scanGallery();
    const unavailable = await prisma.mediaFile.findFirstOrThrow({ where: { id: changed.id } });
    expect(unavailable.available).toBe(false);
    expect(await prisma.media.findUnique({ where: { id: scannedMediaId } })).not.toBeNull();
  }, 120_000);

  it('supports index, organization, reset, and reset-and-organize scans safely', async () => {
    const spa84StorageRoot = join(tempDir, 'storage', 'shared-group');
    const indexSource = join(spa84StorageRoot, 'spa84-index');
    const collisionOneSource = join(spa84StorageRoot, 'spa84-collision-a');
    const collisionTwoSource = join(spa84StorageRoot, 'spa84-collision-b');
    const failureSource = join(spa84StorageRoot, 'spa84-failure');
    const partialSource = join(spa84StorageRoot, 'spa84-partial');
    await Promise.all([
      mkdir(indexSource, { recursive: true }),
      mkdir(collisionOneSource, { recursive: true }),
      mkdir(collisionTwoSource, { recursive: true }),
      mkdir(failureSource, { recursive: true }),
      mkdir(partialSource, { recursive: true }),
    ]);

    await Promise.all([
      writeFile(join(indexSource, 'spa84-sidecar.jpg'), 'spa84 sidecar main'),
      writeFile(join(indexSource, 'spa84-sidecar.jpg.xmp'), 'spa84 sidecar metadata'),
      writeFile(join(collisionOneSource, 'spa84-collision.bin'), 'spa84 collision one'),
      writeFile(join(collisionTwoSource, 'spa84-collision.bin'), 'spa84 collision two'),
      writeFile(join(failureSource, 'spa84-failure.jpg'), 'spa84 failure main'),
      writeFile(join(failureSource, 'spa84-failure.jpg.xmp'), 'spa84 failure sidecar'),
      writeFile(join(partialSource, 'spa84-partial.bin'), 'spa84 partial physical move'),
    ]);

    const indexReport = await scanGallery();
    expect(indexReport.status).toBe('completed');
    expect(indexReport.mode).toBe('index');
    expect(indexReport.reset).toBe(false);
    expect(indexReport.movedItems).toBe(0);
    expect(indexReport.collisionRenamedItems).toBe(0);

    expect(await readFile(join(indexSource, 'spa84-sidecar.jpg'), 'utf8')).toBe('spa84 sidecar main');
    expect(await readFile(join(indexSource, 'spa84-sidecar.jpg.xmp'), 'utf8')).toBe('spa84 sidecar metadata');
    expect(await readFile(join(collisionOneSource, 'spa84-collision.bin'), 'utf8')).toBe('spa84 collision one');
    expect(await readFile(join(failureSource, 'spa84-failure.jpg'), 'utf8')).toBe('spa84 failure main');

    const sidecarMain = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-index/spa84-sidecar.jpg' },
      include: { media: { include: { files: true } } },
    });
    const sidecarMediaId = sidecarMain.media.id;
    const sidecarFileIds = sidecarMain.media.files.map((file) => file.id).sort();

    const collisionFiles = await prisma.mediaFile.findMany({
      where: {
        originalName: 'spa84-collision.bin',
        media: { groupId: 'shared-group' },
        path: {
          in: [
            'shared-group/spa84-collision-a/spa84-collision.bin',
            'shared-group/spa84-collision-b/spa84-collision.bin',
          ],
        },
      },
      include: { media: true },
    });
    expect(collisionFiles).toHaveLength(2);
    const collisionItems = collisionFiles.map((file) => ({
      mediaId: file.media.id,
      fileId: file.id,
    }));

    const failureMain = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-failure/spa84-failure.jpg' },
      include: { media: { include: { files: true } } },
    });
    const failureMediaId = failureMain.media.id;
    const failureSidecar = failureMain.media.files.find((file) => file.path.endsWith('.jpg.xmp'));
    expect(failureSidecar).toBeDefined();
    const failureSidecarFileId = failureSidecar!.id;
    const failureFileIds = failureMain.media.files.map((file) => file.id).sort();

    await prisma.mediaFile.update({
      where: { id: failureSidecarFileId },
      data: { originalName: '../broken.xmp' },
    });

    const partialMain = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-partial/spa84-partial.bin' },
      include: { media: true },
    });
    const partialMediaId = partialMain.media.id;
    const partialFileId = partialMain.id;

    const spa84CapturedAt = new Date('2023-04-15T12:00:00.000Z');
    await Promise.all([
      prisma.media.update({ where: { id: sidecarMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma.media.updateMany({
        where: { id: { in: collisionItems.map((item) => item.mediaId) } },
        data: { capturedAt: spa84CapturedAt },
      }),
      prisma.media.update({ where: { id: failureMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma.media.update({ where: { id: partialMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma.album.update({
        where: { id: linkedAlbumId },
        data: { media: { connect: { id: sidecarMediaId } } },
      }),
    ]);

    const partialTargetStored = 'shared-group/_media/2023/04/spa84-partial.bin';
    const partialTarget = join(spa84StorageRoot, '_media', '2023', '04', 'spa84-partial.bin');
    await mkdir(dirname(partialTarget), { recursive: true });
    await rename(join(partialSource, 'spa84-partial.bin'), partialTarget);

    const organizedReport = await scanGallery({
      mode: 'index-and-organize',
    });
    expect(organizedReport.status).toBe('completed');
    expect(organizedReport.mode).toBe('index-and-organize');
    expect(organizedReport.reset).toBe(false);
    expect(organizedReport.movedItems).toBeGreaterThan(0);
    expect(organizedReport.collisionRenamedItems).toBeGreaterThan(0);
    expect(organizedReport.skippedItems).toBeGreaterThan(0);
    expect(organizedReport.movedFiles).toBeGreaterThan(0);
    expect(organizedReport.failedItems).toBeGreaterThan(0);
    expect(organizedReport.failedFiles).toBeGreaterThan(0);

    const storedAbsolute = (storedPath: string) => join(tempDir, 'storage', ...storedPath.split('/'));
    const organizedSidecar = await prisma.media.findUniqueOrThrow({
      where: { id: sidecarMediaId },
      include: { files: true },
    });
    expect(organizedSidecar.path).toBe('shared-group/_media/2023/04/spa84-sidecar.jpg');
    expect(organizedSidecar.files.map((file) => file.id).sort()).toEqual(sidecarFileIds);
    expect(organizedSidecar.files.map((file) => file.path).sort()).toEqual([
      'shared-group/_media/2023/04/spa84-sidecar.jpg',
      'shared-group/_media/2023/04/spa84-sidecar.jpg.xmp',
    ]);
    for (const file of organizedSidecar.files) {
      expect(file.path.startsWith('shared-group/_media/')).toBe(true);
      expect(file.path).not.toContain('..');
      expect(file.path.split('/').some((segment) => segment.startsWith('.'))).toBe(false);
      expect((await lstat(storedAbsolute(file.path))).isFile()).toBe(true);
    }

    const albumWithSidecar = await prisma.album.findUniqueOrThrow({
      where: { id: linkedAlbumId },
      include: { media: { where: { id: sidecarMediaId }, select: { id: true } } },
    });
    expect(albumWithSidecar.media).toEqual([{ id: sidecarMediaId }]);

    const organizedCollisions = await Promise.all(
      collisionItems.map((item) =>
        prisma.media.findUniqueOrThrow({ where: { id: item.mediaId }, include: { files: true } })
      )
    );
    const collisionPaths = organizedCollisions.map((media) => media.path);
    expect(collisionPaths).toHaveLength(2);
    expect(collisionPaths).toEqual(
      expect.arrayContaining([
        'shared-group/_media/2023/04/spa84-collision.bin',
        'shared-group/_media/2023/04/spa84-collision (1).bin',
      ])
    );
    expect(organizedCollisions.flatMap((media) => media.files.map((file) => file.id)).sort()).toEqual(
      collisionItems.map((item) => item.fileId).sort()
    );
    for (const media of organizedCollisions) {
      expect(media.files).toHaveLength(1);
      expect(media.files[0].path).toBe(media.path);
      expect(media.path.startsWith('shared-group/_media/2023/04/')).toBe(true);
      expect(media.path).not.toContain('..');
      expect((await lstat(storedAbsolute(media.path))).isFile()).toBe(true);
    }

    const failedItem = await prisma.media.findUniqueOrThrow({
      where: { id: failureMediaId },
      include: { files: true },
    });
    expect(failedItem.path).toBe('shared-group/spa84-failure/spa84-failure.jpg');
    expect(failedItem.files.map((file) => file.id).sort()).toEqual(failureFileIds);
    expect(failedItem.files.map((file) => file.path).sort()).toEqual([
      'shared-group/spa84-failure/spa84-failure.jpg',
      'shared-group/spa84-failure/spa84-failure.jpg.xmp',
    ]);
    expect((await lstat(join(failureSource, 'spa84-failure.jpg'))).isFile()).toBe(true);
    expect((await lstat(join(failureSource, 'spa84-failure.jpg.xmp'))).isFile()).toBe(true);

    const reconciledPartial = await prisma.media.findUniqueOrThrow({
      where: { id: partialMediaId },
      include: { files: true },
    });
    expect(reconciledPartial.path).toBe(partialTargetStored);
    expect(reconciledPartial.files).toHaveLength(1);
    expect(reconciledPartial.files[0].id).toBe(partialFileId);
    expect(reconciledPartial.files[0].path).toBe(partialTargetStored);
    expect((await lstat(partialTarget)).isFile()).toBe(true);

    await prisma.mediaFile.update({
      where: { id: failureSidecarFileId },
      data: { originalName: 'spa84-failure.jpg.xmp' },
    });
    const retryReport = await scanGallery({
      mode: 'index-and-organize',
    });
    expect(retryReport.status).toBe('completed');
    expect(retryReport.mode).toBe('index-and-organize');
    expect(retryReport.reset).toBe(false);
    expect(retryReport.failedItems).toBe(0);
    expect(retryReport.failedFiles).toBe(0);
    expect(retryReport.movedItems).toBeGreaterThan(0);

    const repairedFailure = await prisma.media.findUniqueOrThrow({
      where: { id: failureMediaId },
      include: { files: true },
    });
    expect(repairedFailure.path).toBe('shared-group/_media/2023/04/spa84-failure.jpg');
    expect(repairedFailure.files.map((file) => file.id).sort()).toEqual(failureFileIds);
    expect(repairedFailure.files.map((file) => file.path).sort()).toEqual([
      'shared-group/_media/2023/04/spa84-failure.jpg',
      'shared-group/_media/2023/04/spa84-failure.jpg.xmp',
    ]);
    expect(repairedFailure.files[0].mediaId).toBe(failureMediaId);
    expect(repairedFailure.files[1].mediaId).toBe(failureMediaId);
    for (const file of repairedFailure.files) {
      expect(file.path.startsWith('shared-group/_media/')).toBe(true);
      expect(file.path).not.toContain('..');
      expect(file.path.split('/').some((segment) => segment.startsWith('.'))).toBe(false);
      expect((await lstat(storedAbsolute(file.path))).isFile()).toBe(true);
    }

    const resetSource = join(spa84StorageRoot, 'spa84-reset');
    await mkdir(resetSource, { recursive: true });
    await Promise.all([
      writeFile(join(resetSource, 'spa84-reset.jpg'), 'spa84 reset main'),
      writeFile(join(resetSource, 'spa84-reset.jpg.xmp'), 'spa84 reset metadata'),
    ]);

    const resetIndexReport = await scanGallery({
      mode: 'index',
      reset: true,
    });
    expect(resetIndexReport).toMatchObject({
      status: 'completed',
      mode: 'index',
      reset: true,
      movedItems: 0,
    });
    expect(resetIndexReport.indexedFiles).toBeGreaterThan(0);
    expect(await prisma.album.count()).toBe(0);
    expect(
      await prisma.mediaFile.findFirst({
        where: { path: 'shared-group/spa84-reset/spa84-reset.jpg' },
      })
    ).not.toBeNull();
    expect((await lstat(join(resetSource, 'spa84-reset.jpg'))).isFile()).toBe(true);
    expect((await lstat(join(resetSource, 'spa84-reset.jpg.xmp'))).isFile()).toBe(true);

    const resetOrganizeReport = await scanGallery({
      mode: 'index-and-organize',
      reset: true,
    });
    expect(resetOrganizeReport).toMatchObject({
      status: 'completed',
      mode: 'index-and-organize',
      reset: true,
    });
    expect(resetOrganizeReport.movedItems).toBeGreaterThan(0);

    const resetOrganizedMain = await prisma.mediaFile.findFirstOrThrow({
      where: {
        originalName: 'spa84-reset.jpg',
        media: { groupId: 'shared-group' },
      },
      include: { media: { include: { files: true } } },
    });
    expect(resetOrganizedMain.path.startsWith('shared-group/_media/')).toBe(true);
    expect(resetOrganizedMain.media.files.map((file) => file.path).sort()).toEqual([
      resetOrganizedMain.path,
      `${resetOrganizedMain.path}.xmp`,
    ]);
    for (const file of resetOrganizedMain.media.files) {
      expect((await lstat(storedAbsolute(file.path))).isFile()).toBe(true);
    }
    await expect(lstat(join(resetSource, 'spa84-reset.jpg'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(resetSource, 'spa84-reset.jpg.xmp'))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);

  it('returns gallery stats and lists only from groups the caller can read', async () => {
    const statsResponse = await expectRequest(200, '/gallery/stats', reader);
    const stats = (await statsResponse.json()) as { groups: { groupId: string }[] };
    expect(stats).not.toHaveProperty('derivatives');
    const storage = await (await expectRequest(201, '/files/storage', reader, 'POST')).json();
    expect(await (await expectRequest(200, '/files/storage', reader)).json()).toEqual(storage);
    expect(storage.groups.map((group: { groupId: string }) => group.groupId).sort()).toEqual(
      stats.groups.map((group) => group.groupId).sort()
    );
    expect(stats.groups.map((group) => group.groupId)).toEqual(
      expect.arrayContaining(['shared-group', 'personal-reader'])
    );
    expect(stats.groups.map((group) => group.groupId)).not.toContain('personal-owner');

    const galleryResponse = await expectRequest(200, '/gallery?groupIds=shared-group', reader);
    const gallery = (await galleryResponse.json()) as { items: { groupId: string }[] };
    expect(gallery.items.length).toBeGreaterThan(0);
    expect(gallery.items.every((item) => item.groupId === 'shared-group')).toBe(true);
  });

  it('uses a reserved underscore namespace for incoming backups', async () => {
    const config = {
      schedule: '0 2 * * *',
      copyPhotos: true,
      sourceServerLabel: 'Source',
      sourceServerBaseUrl: 'http://source.example.test',
      sourceServerKey: 'source-layout',
      destinationServerLabel: 'Destination',
      destinationServerBaseUrl: 'http://destination.example.test',
      destinationServerKey: 'destination-layout',
    };
    const incoming = await expectRequest(201, '/backups/incoming', serverAdmin, 'POST', config);
    await expectRequest(409, '/backups/incoming', serverAdmin, 'POST', {
      ...config,
      destinationServerKey: 'another-label-for-this-server',
    });
    await expectRequest(400, '/backups/outgoing', serverAdmin, 'POST', {
      ...config,
      destinationPath: '/unrelated',
    });
    await expectRequest(400, '/backups/outgoing', serverAdmin, 'POST', {
      ...config,
      destinationPath: '/storage/_backups/source-layout',
      destinationServerBaseUrl: 'ftp://destination.example.test',
    });
    await expectRequest(201, '/backups/outgoing', serverAdmin, 'POST', {
      ...config,
      destinationPath: '/storage/_backups/source-layout',
    });
    const backup = (await incoming.json()) as { id: string };
    const storedBackup = await prisma.backup.findUniqueOrThrow({ where: { id: backup.id } });
    expect(storedBackup.destinationPath).toBe(join(tempDir, 'storage', '_backups', 'source-layout'));
    expect((await lstat(join(tempDir, 'storage', '_backups', 'source-layout', 'photos'))).isDirectory()).toBe(true);

    await prisma.backup.update({ where: { id: backup.id }, data: { lastError: 'private path' } });
    const update = await expectRequest(200, `/backups/${backup.id}`, serverAdmin, 'PATCH', {
      active: false,
      sourceServerLabel: '  Renamed  ',
    });
    const updated = await update.json();
    expect(updated).toMatchObject({
      active: false,
      sourceServerLabel: 'Renamed',
      copyPhotos: true,
      destinationPath: storedBackup.destinationPath,
      lastError: 'api.backupsRsyncFailed',
      nextRunAt: null,
    });
    expect(updated).not.toHaveProperty('pairSecret');
    expect(storedBackup).not.toHaveProperty('pairSecret');

    const unsafe = await expectRequest(201, '/backups/incoming', serverAdmin, 'POST', {
      ...config,
      sourceServerKey: '../outside',
      destinationServerKey: 'destination-unsafe',
    });
    const normalizedBackup = (await unsafe.json()) as { id: string; sourceServerKey: string };
    const normalizedRecord = await prisma.backup.findUniqueOrThrow({ where: { id: normalizedBackup.id } });
    expect(normalizedBackup.sourceServerKey).toBe('outside');
    expect(normalizedRecord.destinationPath).toBe(join(tempDir, 'storage', '_backups', 'outside'));
  });

  it('validates request bodies and rejects non-whitelisted fields', async () => {
    await expectRequest(400, '/gallery/scan', serverOwner, 'POST', {
      mode: 'index',
      reset: 'yes',
    });
    await expectRequest(400, '/notes', editor, 'POST', { groupId: 'shared-group' });
    await expectRequest(400, '/gallery?condensed=true', editor);
    await expectRequest(404, '/gallery/reset-and-scan', serverOwner, 'POST', { mode: 'index' });
    await expectRequest(400, '/notes', editor, 'POST', {
      groupId: 'shared-group',
      content: 'Valid content',
      unexpectedField: true,
    });
    await expectRequest(400, '/gallery?unexpected=1', editor);
    await expectRequest(400, '/backups/incoming', owner, 'POST', {
      schedule: '0 * * * *',
      sourceServerLabel: 'Src',
      sourceServerBaseUrl: 'http://127.0.0.1:3100',
      sourceServerKey: 'src',
      destinationServerLabel: 'Dst',
      destinationServerBaseUrl: 'http://127.0.0.2:3100',
      destinationServerKey: 'dst',
      unexpectedField: true,
    });
  });

  it('allows only configured CORS_ORIGINS and drops the hardcoded localhost origin', async () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins(' , ')).toEqual([]);

    for (const origin of ['https://allowed.example', 'https://second.example', 'http://localhost:8081']) {
      const response = await request('/notes', editor, 'GET', undefined, { Origin: origin });
      expect(response.headers.get('access-control-allow-origin')).toBe(
        origin === 'http://localhost:8081' ? null : origin
      );
    }
  });

  it('logs compact requests by severity without headers, query strings or bodies', async () => {
    const { AppLogger } = await importBuilt<typeof import('../src/common/app-logger')>('common/app-logger');
    const logger = new AppLogger({ colors: false, forceConsole: true, logLevels: ['log'] });
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const findAll = vi.spyOn(usersService, 'findAll').mockRejectedValueOnce(new InternalServerErrorException());
    Logger.overrideLogger(logger);
    try {
      await expectRequest(201, '/notes?sensitiveQuery=secret-query', editor, 'POST', {
        groupId: 'shared-group',
        content: 'secret-note-body-content',
      });
      await expectRequest(200, '/users/search/private@example.test', editor);
      await expectRequest(401, '/users');
      await expectRequest(500, '/users', serverOwner);

      const timestamp = Logger.getTimestamp();
      const lines = [...stdout.mock.calls, ...stderr.mock.calls].map(([line]) => line.replace(/\d+ms$/, '<duration>'));
      expect(lines).toEqual([
        `${timestamp} POST /api/notes 201 <duration>`,
        `${timestamp} GET /api/users/search/:query 200 <duration>`,
        `${timestamp} WARN GET /api/users 401 <duration>`,
        `${timestamp} ERROR GET /api/users 500 <duration>`,
      ]);
    } finally {
      Logger.overrideLogger(false);
      findAll.mockRestore();
      now.mockRestore();
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it('hides unexpected exceptions and raw HTTP errors from clients', async () => {
    const findAll = vi.spyOn(usersService, 'findAll');
    try {
      for (const error of [new InternalServerErrorException('private path'), new Error('private path')]) {
        findAll.mockRejectedValueOnce(error);
        const response = await expectRequest(500, '/users', serverOwner);
        const body = await response.json();
        expect(body).toMatchObject({ statusCode: 500, message: 'api.commonInternalServerError' });
        expect(JSON.stringify(body)).not.toContain('private path');
      }
    } finally {
      findAll.mockRestore();
    }
  });

  it('returns a stable key without framework text or query parameters for missing routes', async () => {
    const response = await expectRequest(404, '/unknown-route?token=private', owner);
    const body = await response.json();
    expect(body).toMatchObject({ statusCode: 404, message: 'api.commonErrorNotFound' });
    expect(JSON.stringify(body)).not.toContain('private');
  });

  it('rate limits auth endpoints without throttling authenticated resource routes', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expectRequest(401, '/auth/login', undefined, 'POST', {
        email: 'owner@example.test',
        password: 'wrong-password',
      });
    }

    const throttled = await expectRequest(429, '/auth/login', undefined, 'POST', {
      email: 'owner@example.test',
      password: 'wrong-password',
    });
    expect(await throttled.json()).toMatchObject({
      statusCode: 429,
      message: 'api.commonTooManyRequests',
    });

    await expectRequest(200, '/notes', editor);
  });

  it('rejects traversal, absolute paths, and invalid group IDs across file operations', async () => {
    const groupId = 'shared-group';
    await writeFile(join(tempDir, 'files', groupId, 'source.txt'), 'group data');
    const query = (fileUri: string, id = groupId) => new URLSearchParams({ groupId: id, fileUri });
    const body = { groupId, fileUri: 'source.txt', newPath: '', name: 'target.txt' };
    const upload = new FormData();
    upload.append('groupId', groupId);
    upload.append('newPath', '..\\outside');
    upload.append('name', 'upload');
    upload.append('file', new Blob(['data']), 'file.txt');

    const responses = await Promise.all([
      request(`/files?${query('../sentinel.txt')}`, owner),
      request(`/files/info?${query('..\\sentinel.txt')}`, owner),
      request(`/files/download?${query('../../sentinel.txt')}`, owner),
      request(`/files/download?${query('/etc/passwd')}`, owner),
      request(`/files/download?${query('C:\\Windows\\file.txt')}`, owner),
      request(`/files/download?${query('%252e%252e%252fsentinel.txt')}`, owner),
      request(`/files?${query('source.txt', '../other')}`, owner),
      request('/files/all', owner, 'POST', { items: [{ groupId, path: '../other' }] }),
      request('/files/folder', owner, 'POST', { groupId, newPath: '', name: '../other' }),
      request('/files', owner, 'POST', upload),
      request('/files', owner, 'PATCH', { ...body, fileUri: '../sentinel.txt' }),
      request('/files', owner, 'PATCH', { ...body, newPath: '../other' }),
      request('/files', owner, 'PATCH', { ...body, fileUri: 'missing.txt', newPath: '../other' }),
      request('/files/copy', owner, 'POST', { ...body, fileUri: '../sentinel.txt' }),
      request('/files/copy', owner, 'POST', { ...body, newPath: '..\\other' }),
      request('/files/copy', owner, 'POST', { ...body, fileUri: 'missing.txt', newPath: '..\\other' }),
      request('/files', owner, 'DELETE', { groupId, fileUri: '../sentinel.txt' }),
    ]);

    for (const response of responses) {
      expect(response.status, response.url).toBe(400);
      expect(await response.json()).toMatchObject({ message: 'api.filesInvalidPath' });
    }
    expect(await readFile(join(tempDir, 'sentinel.txt'), 'utf8')).toBe('private test data');
    await expectRequest(404, `/files?${query('source.txt', 'missing-group')}`, owner);
  });

  it('rejects unsafe group IDs before creating groups or users', async () => {
    const group = await expectRequest(400, '/groups', owner, 'POST', { id: '../outside', name: 'Unsafe' });
    expect(await group.json()).toMatchObject({ message: 'api.filesInvalidPath' });
    expect(await prisma.group.findUnique({ where: { id: '../outside' } })).toBeNull();

    const unsafeUser = await expectRequest(400, '/users', serverOwner, 'POST', {
      email: 'unsafe-group@example.test',
      password: 'test-password',
      groupId: '..\\outside',
    });
    expect(await unsafeUser.json()).toMatchObject({ message: 'api.filesInvalidPath' });
    expect(await prisma.user.findUnique({ where: { email: 'unsafe-group@example.test' } })).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')(
    'rejects a differently cased ID for an existing group directory',
    async () => {
      const response = await expectRequest(400, '/groups', owner, 'POST', {
        id: 'SHARED-GROUP',
        name: 'Unsafe alias',
      });
      expect(await response.json()).toMatchObject({ message: 'api.filesInvalidPath' });
    }
  );

  it('validates uploads and handles rename, replace, and skip collisions without leaking paths', async () => {
    const groupId = 'shared-group';
    const pathPrefix = 'safe-uploads';
    const destination = { groupId, newPath: pathPrefix };
    const uploadReport = (content: string, conflict?: string) =>
      uploadFile(owner, { ...destination, name: 'report.txt', ...(conflict && { conflict }) }, 'report.txt', content);
    const checkUpload = async (name: string) => {
      const response = await expectRequest(201, '/files/upload-check', owner, 'POST', { ...destination, name });
      return response.json();
    };

    const first = await expectStatus(201, uploadReport('first', 'rename'));
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
      file: { uri: 'safe-uploads/report.txt', groupId },
    });
    expect(JSON.stringify(firstBody)).not.toContain(tempDir.replace(/\\/g, '\\\\'));

    expect(await checkUpload('available.txt')).toMatchObject({
      collision: false,
      suggestedName: 'available.txt',
      canReplace: true,
    });

    const unresolvedCollision = await expectStatus(409, uploadReport('collision'));
    expect(await unresolvedCollision.json()).toMatchObject({ message: 'api.filesUploadCollision' });

    expect(await checkUpload('report.txt')).toMatchObject({
      collision: true,
      suggestedName: 'report (1).txt',
      canReplace: true,
    });

    await mkdir(join(tempDir, 'files', groupId, pathPrefix, 'folder-name'), { recursive: true });
    expect(await checkUpload('folder-name')).toMatchObject({
      collision: true,
      suggestedName: 'folder-name (1)',
      canReplace: false,
    });

    const keepBoth = await expectStatus(201, uploadReport('second', 'rename'));
    expect(await keepBoth.json()).toMatchObject({
      filePath: 'safe-uploads/report (1).txt',
      skipped: false,
      file: { uri: 'safe-uploads/report (1).txt' },
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report (1).txt'), 'utf8')).toBe('second');

    const replace = await expectStatus(201, uploadReport('replacement', 'replace'));
    expect(await replace.json()).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const skip = await expectStatus(201, uploadReport('ignored', 'skip'));
    expect(await skip.json()).toMatchObject({
      message: 'api.filesUploadSkipped',
      filePath: 'safe-uploads/report.txt',
      skipped: true,
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const missing = new FormData();
    missing.append('groupId', groupId);
    missing.append('newPath', pathPrefix);
    missing.append('name', 'missing.txt');
    const missingResponse = await expectRequest(400, '/files', owner, 'POST', missing);
    expect(await missingResponse.json()).toMatchObject({ message: 'api.filesFileRequired' });

    const originalSettings = await (await expectRequest(200, '/settings', serverOwner)).json();
    await expectRequest(200, '/settings', serverOwner, 'PATCH', { ...originalSettings, maxUploadSize: 128 });
    try {
      const tooLarge = await expectStatus(
        413,
        uploadFile(owner, { groupId, newPath: pathPrefix, name: 'too-large.txt' }, 'too-large.txt', 'x'.repeat(129))
      );
      expect(await tooLarge.json()).toMatchObject({ message: 'api.filesUploadTooLarge', params: { maxBytes: 128 } });
      expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
    } finally {
      await expectRequest(200, '/settings', serverOwner, 'PATCH', originalSettings);
    }
  });

  it('removes staged files when validation rejects the upload before the controller runs', async () => {
    const fields = { groupId: 'shared-group', newPath: '', unexpected: 'invalid' };
    await expectStatus(400, uploadFile(owner, fields, 'invalid.txt', 'private'));
    await expectStatus(
      400,
      uploadFile(owner, { ...fields, name: 'invalid', conflict: 'skip' }, 'invalid.txt', 'private')
    );
    expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
  });

  it('round-trips relative paths through folder, upload, list, search, info, download, move, copy, and remove', async () => {
    const groupId = 'shared-group';
    const folder = await expectRequest(201, '/files/folder', owner, 'POST', { groupId, newPath: '', name: 'work' });
    expect(await folder.json()).toMatchObject({ folderDir: 'work' });
    const rootQuery = new URLSearchParams({ groupId, fileUri: '' });
    const rootInfo = await expectRequest(200, `/files/info?${rootQuery}`, owner);
    expect(await rootInfo.json()).toMatchObject({ uri: '', isDirectory: true });

    const upload = new FormData();
    upload.append('groupId', groupId);
    upload.append('newPath', 'work');
    upload.append('name', 'safe.txt');
    upload.append('file', new Blob(['uploaded data']), '..\\safe.txt');
    const uploaded = await expectRequest(201, '/files', owner, 'POST', upload);
    expect(await uploaded.json()).toMatchObject({ filePath: 'work/safe.txt' });

    const directSource = join(tempDir, 'direct-upload.txt');
    await writeFile(directSource, 'direct');
    const directUpload = await filesService.createFile(
      { groupId, newPath: 'work', name: 'direct.txt' },
      {
        fieldname: 'file',
        originalname: 'C:\\elsewhere\\direct.txt',
        encoding: '7bit',
        mimetype: 'text/plain',
        size: 6,
        buffer: Buffer.alloc(0),
        stream: Readable.from([]),
        destination: dirname(directSource),
        filename: 'direct-upload.txt',
        path: directSource,
      },
      {
        sub: owner.user.id,
        email: owner.user.email,
        role: 'user',
        typ: 'access',
        sid: jwtService.verify<{ sid: string }>(owner.accessToken).sid,
      }
    );
    expect(directUpload.filePath).toBe('work/direct.txt');

    const listing = await expectRequest(201, '/files/all', owner, 'POST', {
      items: [{ groupId, path: 'work' }],
    });
    expect(await listing.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'safe.txt', uri: 'work/safe.txt' }),
        expect.objectContaining({ name: 'direct.txt', uri: 'work/direct.txt' }),
      ])
    );
    const query = new URLSearchParams({ groupId, fileUri: 'work/safe.txt' });
    const info = await expectRequest(200, `/files/info?${query}`, owner);
    expect(await info.json()).toMatchObject({ uri: 'work/safe.txt' });
    const download = await expectRequest(200, `/files/download?${query}`, owner);
    expect(await download.text()).toBe('uploaded data');
    const search = await expectRequest(200, '/files/search?query=safe.txt', owner);
    expect(await search.json()).toContainEqual(expect.objectContaining({ groupId, uri: 'work/safe.txt' }));

    await expectRequest(200, '/files', owner, 'PATCH', {
      groupId,
      fileUri: 'work/safe.txt',
      newPath: 'work',
      name: 'moved.txt',
    });
    await expectRequest(201, '/files/copy', owner, 'POST', {
      groupId,
      fileUri: 'work/moved.txt',
      newPath: '',
      name: 'copied.txt',
    });
    expect(await readFile(join(tempDir, 'files', groupId, 'copied.txt'), 'utf8')).toBe('uploaded data');
    await expectRequest(200, '/files', owner, 'DELETE', { groupId, fileUri: 'copied.txt' });
  });

  it('pages folders first across groups with deterministic ties and metadata-only listings', async () => {
    const items = ['shared-group', 'personal-owner'].map((groupId) => ({ groupId, path: 'paged' }));
    for (const { groupId } of items) {
      const directory = join(tempDir, 'files', groupId, 'paged');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'same.txt'), 'abc');
    }
    const directory = join(tempDir, 'files', 'shared-group', 'paged');
    await mkdir(join(directory, 'z-folder'));
    await writeFile(join(directory, 'first.zip'), 'longest');
    await writeFile(join(directory, 'last.csv'), 'x');
    await utimes(join(directory, 'last.csv'), 100, 100);

    const list = async (options: object) => {
      const response = await expectRequest(201, '/files/all', owner, 'POST', { items, ...options });
      return (await response.json()) as { groupId: string; name: string }[];
    };
    const pages = await Promise.all([0, 2, 4, 6].map((skip) => list({ skip, take: 2, sort: 'size', order: -1 })));
    expect(pages.map((page) => page.length)).toEqual([2, 2, 1, 0]);
    expect(pages.flat().map((entry) => entry.name)).toEqual([
      'z-folder',
      'first.zip',
      'same.txt',
      'same.txt',
      'last.csv',
    ]);
    expect(pages[1].map((entry) => entry.groupId)).toEqual(['personal-owner', 'shared-group']);
    expect(await list({ items: [...items].reverse(), skip: 2, take: 2, sort: 'size', order: -1 })).toEqual(pages[1]);
    expect(pages[0][1]).toMatchObject({ uri: 'paged/first.zip', size: 7 });
    expect(pages[0][1]).not.toHaveProperty('md5');
    expect(pages[0][1]).not.toHaveProperty('filePath');
    const info = await request('/files/info?groupId=shared-group&fileUri=paged/same.txt', owner);
    expect(await info.json()).toMatchObject({ md5: createHash('md5').update('abc').digest('hex') });
    expect(await list({ directoriesOnly: true })).toEqual([pages[0][0]]);
    for (const sort of ['date', 'type']) {
      expect((await list({ sort, skip: 1, take: 1 }))[0].name).toBe('last.csv');
    }
    expect((await list({ order: -1, take: 2 })).map((entry) => entry.name)).toEqual(['z-folder', 'same.txt']);
    expect(await list({ items: [{ ...items[0], skip: 1, take: 1 }] })).toEqual([pages[0][1]]);
    for (const options of [{ skip: -1 }, { take: 1.5 }, { take: 201 }, { sort: 'unknown' }, { order: 0 }]) {
      await expectRequest(400, '/files/all', owner, 'POST', { items, ...options });
    }
  });

  it('streams a read-only selection as one ZIP and rejects invalid entries before streaming', async () => {
    const groupId = 'shared-group';
    const dir = join(tempDir, 'files', groupId, 'archive');
    const download = (status: number, items: string[], user = reader) =>
      expectRequest(status, '/files/archive', user, 'POST', { groupId, source: 'files', items });
    await mkdir(join(dir, 'empty'), { recursive: true });
    try {
      await writeFile(join(dir, 'żółć.txt'), 'text');
      await writeFile(join(dir, 'bytes.bin'), Buffer.from([255, 0, 12]));
      const response = await download(200, ['archive', 'archive/żółć.txt']);
      expect(response.headers.get('content-type')).toContain('application/zip');
      expect(response.headers.get('cache-control')).toContain('no-store');
      const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
      expect(Object.keys(entries).sort()).toEqual([
        'archive/',
        'archive/bytes.bin',
        'archive/empty/',
        'archive/żółć.txt',
      ]);
      expect(strFromU8(entries['archive/żółć.txt']!)).toBe('text');
      expect([...entries['archive/bytes.bin']!]).toEqual([255, 0, 12]);
      const siblings = await download(200, ['archive/empty', 'archive/bytes.bin']);
      expect(Object.keys(unzipSync(new Uint8Array(await siblings.arrayBuffer())))).toEqual(['empty/', 'bytes.bin']);
      await download(401, ['archive'], outsider);
      await download(400, []);
      await download(404, ['archive', 'missing.txt']);
      for (const invalid of ['.', '', '/absolute', '../other', '%252e%252e/escape', 'C:/outside']) {
        await download(400, ['archive', invalid]);
      }
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('skips all symlinks in listings and search, and rejects reading or writing through them', async () => {
    const groupId = 'shared-group';
    const groupRoot = join(tempDir, 'files', groupId);
    const outside = join(tempDir, 'outside');
    const inside = join(groupRoot, 'inside-target');
    await mkdir(outside);
    await mkdir(inside);
    await writeFile(join(outside, 'outside-secret.txt'), 'outside data');
    await writeFile(join(inside, 'inside.txt'), 'inside data');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(outside, join(groupRoot, 'outside-link'), linkType);
    await symlink(inside, join(groupRoot, 'inside-link'), linkType);

    const listing = await expectRequest(201, '/files/all', owner, 'POST', { items: [{ groupId, path: '' }] });
    const entries = (await listing.json()) as { name: string }[];
    expect(entries).not.toContainEqual(expect.objectContaining({ name: 'inside-link' }));
    expect(entries).not.toContainEqual(expect.objectContaining({ name: 'outside-link' }));
    const insideQuery = new URLSearchParams({ groupId, fileUri: 'inside-link/inside.txt' });
    await expectRequest(400, `/files/download?${insideQuery}`, owner);

    const outsideQuery = new URLSearchParams({ groupId, fileUri: 'outside-link/outside-secret.txt' });
    await expectRequest(400, `/files/download?${outsideQuery}`, owner);
    await expectRequest(400, '/files/folder', owner, 'POST', {
      groupId,
      newPath: 'outside-link',
      name: 'forbidden',
    });
    for (const endpoint of ['/files', '/files/copy']) {
      await expectRequest(400, endpoint, owner, endpoint === '/files' ? 'PATCH' : 'POST', {
        groupId,
        fileUri: 'source.txt',
        newPath: 'outside-link',
        name: 'forbidden.txt',
      });
    }
    const search = await request('/files/search?query=outside-secret', owner);
    expect(await search.json()).not.toContainEqual(expect.objectContaining({ groupId }));
    expect(await readFile(join(outside, 'outside-secret.txt'), 'utf8')).toBe('outside data');

    await symlink(outside, join(inside, 'outside-child'), linkType);
    await expectRequest(400, '/files/archive', reader, 'POST', { groupId, source: 'files', items: ['inside-target'] });
    await expectRequest(201, '/files/copy', owner, 'POST', {
      groupId,
      fileUri: 'inside-target',
      newPath: '',
      name: 'inside-copy',
    });
    await expect(lstat(join(groupRoot, 'inside-copy', 'outside-child'))).rejects.toMatchObject({ code: 'ENOENT' });
    const copied = await request('/files/all', owner, 'POST', {
      items: [{ groupId, path: 'inside-copy' }],
    });
    expect(await copied.json()).toEqual([expect.objectContaining({ name: 'inside.txt' })]);
  });

  it('copies and moves between groups without merging or replacing, updating both cached totals', async () => {
    const groupId = 'personal-editor';
    const destinationGroupId = 'shared-group';
    const source = join(tempDir, 'files', groupId, 'transfer');
    const target = join(tempDir, 'files', destinationGroupId, 'transfer');
    await mkdir(join(source, 'empty'), { recursive: true });
    await mkdir(join(target, 'transfer'), { recursive: true });
    await writeFile(join(source, 'file.txt'), 'abc');
    await writeFile(join(target, 'file.txt'), 'existing');
    const usage = async (refresh = false) => {
      const response = await expectRequest(refresh ? 201 : 200, '/files/storage', editor, refresh ? 'POST' : 'GET');
      const { groups } = await response.json();
      return [groupId, destinationGroupId].map(
        (id) => groups.find((group: { groupId: string }) => group.groupId === id).files
      );
    };
    const [before, other] = await usage(true);
    const dto = { groupId, destinationGroupId, newPath: 'transfer', name: 'file.txt', fileUri: 'transfer/file.txt' };
    const copy = await expectRequest(201, '/files/copy', editor, 'POST', { ...dto, conflict: 'replace' });
    expect(await copy.json()).toMatchObject({
      groupId,
      destinationGroupId,
      fileUri: dto.fileUri,
      filePath: 'transfer/file (1).txt',
    });
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('abc');
    expect(await readFile(join(target, 'file.txt'), 'utf8')).toBe('existing');
    expect(await readFile(join(target, 'file (1).txt'), 'utf8')).toBe('abc');
    expect(await usage()).toEqual([before, { count: other.count + 1, bytes: other.bytes + 3 }]);

    // The destination has the same relative path as the source directory.
    const moved = await expectRequest(200, '/files', editor, 'PATCH', {
      ...dto,
      name: 'transfer',
      fileUri: 'transfer',
    });
    expect(await moved.json()).toMatchObject({
      groupId,
      destinationGroupId,
      fileUri: 'transfer',
      filePath: 'transfer/transfer (1)',
    });
    await expect(lstat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(join(target, 'transfer'))).toEqual([]);
    expect(await readdir(join(target, 'transfer (1)', 'empty'))).toEqual([]);
    expect(await readFile(join(target, 'transfer (1)', 'file.txt'), 'utf8')).toBe('abc');
    expect(await usage()).toEqual([
      { count: before.count - 1, bytes: before.bytes - 3 },
      { count: other.count + 2, bytes: other.bytes + 6 },
    ]);
    const reverse = { groupId: destinationGroupId, destinationGroupId: groupId, newPath: '', name: 'transfer' };
    await expectRequest(201, '/files/copy', editor, 'POST', { ...reverse, fileUri: 'transfer/transfer (1)' });
    expect(await readdir(join(source, 'empty'))).toEqual([]);
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('abc');
    const fileMove = await expectRequest(200, '/files', editor, 'PATCH', {
      ...reverse,
      fileUri: 'transfer/file (1).txt',
      newPath: 'transfer',
      name: 'file.txt',
      conflict: 'replace',
    });
    expect(await fileMove.json()).toMatchObject({ filePath: 'transfer/file (1).txt' });
    await expect(lstat(join(target, 'file (1).txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(source, 'file (1).txt'), 'utf8')).toBe('abc');
    expect(await usage()).toEqual(await usage(true));
  });

  it('requires edit access at both ends and preserves the whole source on an unsafe group transfer', async () => {
    const groupId = 'shared-group';
    const destinationGroupId = 'personal-editor';
    const source = join(tempDir, 'files', groupId, 'unsafe-tree');
    const target = join(tempDir, 'files', destinationGroupId);
    await mkdir(source);
    await mkdir(target, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'keep');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(join(tempDir, 'storage'), join(source, 'link'), linkType);
    await symlink(source, join(target, 'link'), linkType);
    try {
      for (const [endpoint, method] of [
        ['/files', 'PATCH'],
        ['/files/copy', 'POST'],
      ]) {
        const dto = { groupId, destinationGroupId, fileUri: 'unsafe-tree', name: 'unsafe-tree', newPath: '' };
        await expectRequest(403, endpoint, reader, method, { ...dto, destinationGroupId: 'personal-reader' });
        await expectRequest(403, endpoint, reader, method, {
          ...dto,
          groupId: 'personal-reader',
          destinationGroupId: groupId,
        });
        await expectRequest(400, endpoint, editor, method, { ...dto, destinationGroupId: '../other' });
        await expectRequest(400, endpoint, editor, method, { ...dto, destinationGroupId: null });
        await expectRequest(400, endpoint, editor, method, { ...dto, newPath: '../other' });
        await expectRequest(400, endpoint, editor, method, {
          ...dto,
          fileUri: 'unsafe-tree/file.txt',
          newPath: 'link',
        });
        await expectRequest(400, endpoint, editor, method, dto);
        await expect(lstat(join(target, 'unsafe-tree'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('keep');
        expect((await lstat(join(source, 'link'))).isSymbolicLink()).toBe(true);
      }
    } finally {
      await rm(join(source, 'link'));
      await rm(join(target, 'link'));
    }
  });

  it('requires a collision choice and only replaces distinct regular files', async () => {
    const groupId = 'shared-group';
    const root = join(tempDir, 'files', groupId, 'choices');
    await mkdir(join(root, 'folder.ext'), { recursive: true });
    await mkdir(join(root, 'folder.ext (1)'));
    await writeFile(join(root, 'original.txt'), 'original');
    await writeFile(join(root, 'incoming.txt'), 'incoming');
    const dto = { groupId, fileUri: 'choices/incoming.txt', newPath: 'choices', name: 'original.txt' };
    for (const [endpoint, method] of [
      ['/files', 'PATCH'],
      ['/files/copy', 'POST'],
    ]) {
      const conflict = await expectRequest(409, endpoint, editor, method, dto);
      expect(await conflict.json()).toMatchObject({ message: 'api.filesUploadCollision' });
      await expectRequest(400, endpoint, editor, method, { ...dto, conflict: 'unknown' });
      const replace = { ...dto, conflict: 'replace' };
      await expectRequest(403, endpoint, reader, method, replace);
      await expectRequest(409, endpoint, editor, method, { ...replace, name: 'folder.ext' });
      await expectRequest(409, endpoint, editor, method, { ...replace, fileUri: 'choices/folder.ext' });
      await expectRequest(400, endpoint, editor, method, { ...replace, name: 'incoming.txt' });
    }
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('original');
    expect(await readFile(join(root, 'incoming.txt'), 'utf8')).toBe('incoming');
    expect(await readdir(root)).toHaveLength(4);
    const check = await expectRequest(201, '/files/upload-check', editor, 'POST', {
      groupId,
      newPath: 'choices',
      name: 'folder.ext',
      isDirectory: true,
    });
    expect(await check.json()).toMatchObject({ collision: true, suggestedName: 'folder.ext (2)', canReplace: false });
    const kept = await expectRequest(201, '/files/copy', editor, 'POST', {
      ...dto,
      fileUri: 'choices/folder.ext',
      name: 'folder.ext',
      conflict: 'rename',
    });
    expect(await kept.json()).toMatchObject({ filePath: 'choices/folder.ext (2)' });
    await expectRequest(201, '/files/copy', editor, 'POST', { ...dto, conflict: 'replace' });
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('incoming');
    await writeFile(join(root, 'incoming.txt'), 'moved');
    await expectRequest(200, '/files', editor, 'PATCH', { ...dto, conflict: 'replace' });
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('moved');
    await expect(lstat(join(root, 'incoming.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serves browsing and uploads while a folder copy is in progress and keeps a late collision', async () => {
    const groupId = 'shared-group';
    const root = join(tempDir, 'files', groupId, 'slow-copy');
    await mkdir(join(root, 'source', 'nested'), { recursive: true });
    await writeFile(join(root, 'source', 'nested', 'file'), 'original');
    const dto = { groupId, fileUri: 'slow-copy/source', newPath: 'slow-copy', name: 'result', conflict: 'rename' };
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const copyFile = fs.promises.copyFile;
    using copy = vi.spyOn(fs.promises, 'copyFile');
    copy.mockImplementationOnce(async (...args) => {
      started.resolve();
      await resume.promise;
      await copyFile(...args);
    });
    const pending = request('/files/copy', editor, 'POST', dto);
    try {
      expect(await Promise.race([started.promise, pending])).toBeUndefined();
      const listing = await expectRequest(201, '/files/all', reader, 'POST', {
        items: [{ groupId, path: dto.newPath }],
      });
      expect(await listing.json()).toMatchObject([{ name: 'source' }]);
      await expectStatus(201, uploadFile(owner, { groupId, newPath: dto.newPath, name: dto.name }, 'result', 'new'));
    } finally {
      resume.resolve();
      await pending;
    }
    const response = await expectStatus(201, pending);
    expect(await response.json()).toMatchObject({ filePath: 'slow-copy/result (1)' });
    expect(await readFile(join(root, 'result'), 'utf8')).toBe('new');
    expect(await readFile(join(root, 'result (1)', 'nested', 'file'), 'utf8')).toBe('original');
  });

  it('discards a partially staged folder after a copy error without changing either side', async () => {
    const groupId = 'shared-group';
    const root = join(tempDir, 'files', groupId, 'failed-copy');
    await mkdir(join(root, 'source'), { recursive: true });
    await writeFile(join(root, 'source', 'a'), 'first');
    await writeFile(join(root, 'source', 'b'), 'second');
    await writeFile(join(root, 'result'), 'existing');
    const copyFile = fs.promises.copyFile;
    using copy = vi.spyOn(fs.promises, 'copyFile');
    copy.mockImplementationOnce(copyFile).mockRejectedValueOnce(new Error('Interrupted copy'));
    await expectRequest(500, '/files/copy', editor, 'POST', {
      groupId,
      fileUri: 'failed-copy/source',
      newPath: 'failed-copy',
      name: 'result',
      conflict: 'rename',
    });
    expect(copy).toHaveBeenCalledTimes(2);
    expect((await readdir(root)).sort()).toEqual(['result', 'source']);
    expect(await readFile(join(root, 'result'), 'utf8')).toBe('existing');
    expect(await readFile(join(root, 'source', 'a'), 'utf8')).toBe('first');
    expect(await readFile(join(root, 'source', 'b'), 'utf8')).toBe('second');
    expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
  });

  it('refuses to replace a different file that arrived while copying', async () => {
    const groupId = 'shared-group';
    const newPath = 'replace-race';
    const root = join(tempDir, 'files', groupId, newPath);
    await mkdir(root);
    await writeFile(join(root, 'source'), 'incoming');
    await writeFile(join(root, 'target'), 'original');
    const destination = { groupId, newPath, name: 'target', conflict: 'replace' };
    const copyFile = fs.promises.copyFile;
    using copy = vi.spyOn(fs.promises, 'copyFile');
    copy.mockImplementationOnce(async (...args) => {
      await copyFile(...args);
      await expectStatus(201, uploadFile(owner, destination, 'target', 'newer'));
    });
    await expectRequest(409, '/files/copy', editor, 'POST', { ...destination, fileUri: 'replace-race/source' });
    expect(await readFile(join(root, 'target'), 'utf8')).toBe('newer');
    expect(await readFile(join(root, 'source'), 'utf8')).toBe('incoming');
    expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
  });

  it('protects the moving folder and rechecks edit access after scanning it', async () => {
    const groupId = 'shared-group';
    const destinationGroupId = 'personal-editor';
    const fileUri = 'move-race';
    const root = join(tempDir, 'files', groupId, fileUri);
    await mkdir(root);
    await writeFile(join(root, 'source'), 'original');
    const where = { groupId_userId: { groupId, userId: editor.user.id } };
    const opendir = fs.promises.opendir;
    using scan = vi.spyOn(fs.promises, 'opendir');
    scan.mockImplementationOnce(async (...args) => {
      await expectRequest(409, '/files/folder', owner, 'POST', { groupId, newPath: fileUri, name: 'late' });
      await prisma.groupMember.update({ where, data: { access: 'read' } });
      return opendir(...args);
    });
    try {
      await expectRequest(403, '/files', editor, 'PATCH', {
        groupId,
        destinationGroupId,
        fileUri,
        newPath: '',
        name: fileUri,
      });
    } finally {
      await prisma.groupMember.update({ where, data: { access: 'edit' } });
    }
    expect(await readFile(join(root, 'source'), 'utf8')).toBe('original');
    await expect(lstat(join(tempDir, 'files', destinationGroupId, fileUri))).rejects.toMatchObject({ code: 'ENOENT' });
    await expectRequest(201, '/files/folder', editor, 'POST', { groupId, newPath: fileUri, name: 'retry' });
  });

  it('returns actual paths for competing copies and moves alongside a failed item', async () => {
    const groupId = 'shared-group';
    const root = join(tempDir, 'files', groupId, 'bulk');
    await mkdir(root);
    for (const name of ['report.txt', 'report (1).txt', 'a', 'b']) await writeFile(join(root, name), name);
    const transfer = (source: string, method: string, status: number) =>
      expectRequest(status, method === 'POST' ? '/files/copy' : '/files', editor, method, {
        groupId,
        fileUri: 'bulk/' + source,
        newPath: 'bulk',
        name: 'report.txt',
        conflict: 'rename',
      });
    const [copy, move] = await Promise.all([
      transfer('a', 'POST', 201),
      transfer('b', 'PATCH', 200),
      transfer('missing', 'PATCH', 404),
    ]);
    const results = await Promise.all([copy.json(), move.json()]);
    expect(results.map((item) => item.filePath).sort()).toEqual(['bulk/report (2).txt', 'bulk/report (3).txt']);
    expect(results.map((item) => item.fileUri)).toEqual(['bulk/a', 'bulk/b']);
    for (const { fileUri, filePath } of results) {
      expect(await readFile(join(root, '..', filePath), 'utf8')).toBe(fileUri.slice(5));
    }
    for (const name of ['report.txt', 'report (1).txt', 'a'])
      expect(await readFile(join(root, name), 'utf8')).toBe(name);
    await expect(lstat(join(root, 'b'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects root, self and descendant destinations before creating directories', async () => {
    const groupId = 'shared-group';
    const folder = join(tempDir, 'files', groupId, 'self');
    await mkdir(folder);
    for (const endpoint of ['/files', '/files/copy']) {
      const transfer = (fileUri: string, newPath: string, name = 'item') =>
        expectRequest(400, endpoint, editor, endpoint === '/files' ? 'PATCH' : 'POST', {
          groupId,
          fileUri,
          newPath,
          name,
        });
      await transfer('.', '');
      await transfer('self', 'self');
      await transfer('self', 'self\\nested/deep');
      await transfer('self', '', 'self/nested');
    }
    expect(await readdir(folder)).toEqual([]);
  });

  it('refuses hard-linked files in downloads, metadata, copies and searches', async () => {
    const groupId = 'shared-group';
    const fileUri = 'another-group-link.txt';
    const other = join(tempDir, 'other-private.txt');
    const alias = join(tempDir, 'files', groupId, fileUri);
    await writeFile(other, 'private');
    await link(other, alias);
    try {
      const query = new URLSearchParams({ groupId, fileUri });
      await expectRequest(400, '/files/download?' + query, editor);
      await expectRequest(400, '/files/info?' + query, editor);
      await expectRequest(400, '/files/copy', editor, 'POST', { groupId, fileUri, newPath: '', name: 'new' });
      expect(await (await expectRequest(200, '/files/search?query=' + fileUri, editor)).json()).toEqual([]);
    } finally {
      await rm(alias);
    }
  });

  it('does not merge a copied folder into an existing suffix containing an outside symlink', async () => {
    const groupId = 'shared-group';
    const groupRoot = join(tempDir, 'files', groupId);
    const outside = join(tempDir, 'copy-outside');
    await mkdir(join(groupRoot, 'copy-source', 'nested'), { recursive: true });
    await mkdir(join(groupRoot, 'collision'));
    await mkdir(join(groupRoot, 'collision (1)'));
    await mkdir(outside);
    await writeFile(join(groupRoot, 'copy-source', 'nested', 'file.txt'), 'group data');
    await writeFile(join(outside, 'file.txt'), 'outside data');
    await symlink(
      outside,
      join(groupRoot, 'collision (1)', 'nested'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    await expectRequest(201, '/files/copy', owner, 'POST', {
      groupId,
      fileUri: 'copy-source',
      newPath: '',
      name: 'collision',
      conflict: 'rename',
    });
    expect(await readFile(join(groupRoot, 'collision (2)', 'nested', 'file.txt'), 'utf8')).toBe('group data');
    expect(await readFile(join(outside, 'file.txt'), 'utf8')).toBe('outside data');
  });

  it('rejects edits and deletes of an owned note after group access is removed', async () => {
    const formerEditor = await createAuthorizedAccount('former-editor');
    await expectRequest(200, '/groups/shared-group/add_member', owner, 'PATCH', {
      userId: formerEditor.user.id,
      access: 'edit',
    });
    await acceptGroupInvite(formerEditor, 'shared-group');
    const note = await expectRequest(201, '/notes', formerEditor, 'POST', {
      groupId: 'shared-group',
      content: 'Former editor note',
    });
    const body = (await note.json()) as { id: string; updatedAt: string };
    const id = body.id;
    await expectRequest(200, '/groups/shared-group/remove_member', owner, 'PATCH', {
      userId: formerEditor.user.id,
    });
    await expectRequest(403, `/notes/${id}`, formerEditor, 'PATCH', {
      content: 'Changed',
      updatedAt: body.updatedAt,
    });
    await expectRequest(403, `/notes/${id}`, formerEditor, 'DELETE');
  });

  it('restricts user creation roles to owner, hashes passwords, and omits password from responses', async () => {
    await expectRequest(403, '/users', reader, 'POST', {
      email: 'unexpected@example.test',
      password: 'test-password',
      groupId: 'unexpected',
    });

    const serviceCreated = await usersService.create({
      email: 'service-direct@example.test',
      password: 'direct-password',
      role: 'admin',
      groupId: 'personal-service-direct',
    });
    expect(serviceCreated.role).toBe('user');
    expect(serviceCreated).not.toHaveProperty('password');

    const adminCreateRes = await expectRequest(201, '/users', serverAdmin, 'POST', {
      email: 'created-by-admin@example.test',
      password: 'admin-created-password',
      name: 'Created By Admin',
      role: 'admin',
    });
    const adminCreated = (await adminCreateRes.json()) as Record<string, unknown> & { id: string; role: string };
    expect(adminCreated.role).toBe('user');
    expect(adminCreated).not.toHaveProperty('password');

    const storedAdminCreated = await prisma.user.findUniqueOrThrow({ where: { id: adminCreated.id } });
    expect(storedAdminCreated.password).not.toBe('admin-created-password');
    expect(await compare('admin-created-password', storedAdminCreated.password)).toBe(true);
    expect(
      await prisma.group.findFirst({
        where: { ownerId: adminCreated.id, personal: true, deletedAt: null },
      })
    ).not.toBeNull();
    await expect(
      authService.login({ email: 'created-by-admin@example.test', password: 'admin-created-password' })
    ).resolves.toMatchObject({ user: { id: adminCreated.id, role: 'user' } });

    const ownerAdminRes = await expectRequest(201, '/users', serverOwner, 'POST', {
      email: 'created-admin@example.test',
      password: 'owner-created-password',
      role: 'admin',
    });
    const ownerCreatedAdmin = (await ownerAdminRes.json()) as Record<string, unknown> & { id: string; role: string };
    expect(ownerCreatedAdmin.role).toBe('admin');
    expect(ownerCreatedAdmin).not.toHaveProperty('password');

    await expectRequest(403, '/users', serverOwner, 'POST', {
      email: 'second-owner@example.test',
      password: 'owner-created-password',
      role: 'owner',
      groupId: 'personal-second-owner',
    });
  });

  it('restricts user listing and user detail lookups while keeping search minimal', async () => {
    await expectRequest(403, '/users', reader);
    const adminListRes = await expectRequest(200, '/users', serverAdmin);
    const listedUsers = (await adminListRes.json()) as Record<string, unknown>[];
    expect(listedUsers.length).toBeGreaterThan(0);
    for (const item of listedUsers) {
      expect(item).not.toHaveProperty('password');
    }

    const selfDetailRes = await expectRequest(200, `/users/${reader.user.id}`, reader);
    expect(await selfDetailRes.json()).not.toHaveProperty('password');

    await expectRequest(403, `/users/${editor.user.id}`, reader);
    await expectRequest(200, `/users/${editor.user.id}`, serverAdmin);

    const searchRes = await expectRequest(200, '/users/search/reader@example.test', editor);
    const searchResults = (await searchRes.json()) as Record<string, unknown>[];
    expect(searchResults.length).toBeGreaterThan(0);
    for (const item of searchResults) {
      expect(Object.keys(item).sort()).toEqual(['email', 'id', 'name']);
    }
  });

  it('enforces PATCH /users/:id ownership, owner-only role updates, and bcrypt password hashing', async () => {
    const selfUpdateRes = await expectRequest(200, `/users/${reader.user.id}`, reader, 'PATCH', {
      name: 'Reader Self Name',
      settings: { theme: 'dark' },
    });
    const selfUpdated = (await selfUpdateRes.json()) as Record<string, unknown>;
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

    const promoteRes = await expectRequest(200, `/users/${outsider.user.id}`, serverOwner, 'PATCH', {
      role: 'admin',
    });
    expect(((await promoteRes.json()) as { role: string }).role).toBe('admin');

    await expectRequest(403, `/users/${outsider.user.id}`, serverAdmin, 'PATCH', { name: 'Admin Vs Admin' });

    const demoteRes = await expectRequest(200, `/users/${outsider.user.id}`, serverOwner, 'PATCH', {
      role: 'user',
    });
    expect(((await demoteRes.json()) as { role: string }).role).toBe('user');

    await expectRequest(403, `/users/${outsider.user.id}`, serverOwner, 'PATCH', { role: 'owner' });
    await expectRequest(403, `/users/${serverOwner.user.id}`, serverOwner, 'PATCH', { role: 'admin' });

    const passwordResetRes = await expectRequest(200, `/users/${outsider.user.id}`, serverAdmin, 'PATCH', {
      password: 'rotated-by-admin-password',
    });
    expect(await passwordResetRes.json()).not.toHaveProperty('password');

    const storedOutsider = await prisma.user.findUniqueOrThrow({ where: { id: outsider.user.id } });
    expect(storedOutsider.password).not.toBe('rotated-by-admin-password');
    expect(await compare('rotated-by-admin-password', storedOutsider.password)).toBe(true);
    await expect(
      authService.login({ email: 'outsider@example.test', password: 'rotated-by-admin-password' })
    ).resolves.toMatchObject({ user: { id: outsider.user.id } });
  });

  it('supports /users/me profile color updates and verified password changes', async () => {
    for (const privileged of [serverAdmin, serverOwner]) {
      await expectRequest(403, `/users/${privileged.user.id}`, privileged, 'PATCH', { password: 'unverified' });
    }
    const account = await createAuthorizedAccount('profile-flow');
    const other = await authService.login({ email: account.user.email, password: 'test-password' });

    const profileRes = await expectRequest(200, '/users/me', account);
    expect(await profileRes.json()).toMatchObject({ id: account.user.id, email: account.user.email, color: null });

    await expectRequest(400, '/users/me', account, 'PATCH', {
      color: 'not-a-color',
    });

    const updateRes = await expectRequest(200, '/users/me', account, 'PATCH', {
      name: 'Profile Flow',
      color: '#7c3aed',
    });
    expect(await updateRes.json()).toMatchObject({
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
      currentPassword: 'test-password',
      newPassword: 'weak',
    });

    await expectRequest(200, '/users/me', other);
    await expectRequest(204, '/users/me/password', account, 'POST', {
      currentPassword: 'test-password',
      newPassword: 'NewPassword1',
    });
    await expectRequest(200, '/users/me', account);
    await expectRequest(401, '/users/me', other);
    await expect(authService.refresh({ refreshToken: other.refreshToken })).rejects.toMatchObject({ status: 401 });
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(authService.login({ email: account.user.email, password: 'NewPassword1' })).resolves.toMatchObject({
      user: { id: account.user.id, color: '#7c3aed' },
    });
  });

  it('disables regular users immediately and allows an authorized admin to enable them again', async () => {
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
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
    const disabledSearch = await request('/users/search/disable-target@example.test', serverOwner);
    expect(await disabledSearch.json()).toEqual([]);

    const enabled = await expectRequest(200, `/users/${account.user.id}`, serverAdmin, 'PATCH', {
      disabled: false,
    });
    expect(await enabled.json()).toMatchObject({ id: account.user.id, disabledAt: null });
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).resolves.toMatchObject({
      user: { id: account.user.id },
    });
  });

  it('allows owner and admin to delete regular users while protecting owner and admin accounts', async () => {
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
      await expectRequest(403, `/users/${targetId}`, actor, 'DELETE', { personalGroupAction: 'transfer' });
    }

    const adminDeleteUserRes = await expectRequest(200, `/users/${targetUser.id}`, serverAdmin, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(await adminDeleteUserRes.json()).not.toHaveProperty('password');

    const ownerDeleteAdminRes = await expectRequest(200, `/users/${targetAdmin.id}`, serverOwner, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(await ownerDeleteAdminRes.json()).not.toHaveProperty('password');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: targetUser.id } })).deletedAt).toBeInstanceOf(Date);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: targetAdmin.id } })).deletedAt).toBeInstanceOf(Date);
  });

  it('transfers a deleted user personal group and content to the managing account', async () => {
    const account = await createAuthorizedAccount('transfer-target');
    const personalGroup = await prisma.group.findFirstOrThrow({
      where: { ownerId: account.user.id, personal: true },
    });
    const note = await prisma.note.create({
      data: {
        content: 'Transfer this note',
        ownerId: account.user.id,
        groupId: personalGroup.id,
      },
    });

    const deleted = await expectRequest(200, `/users/${account.user.id}`, serverAdmin, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(await deleted.json()).toMatchObject({
      id: account.user.id,
      disabledAt: expect.any(String),
      deletedAt: expect.any(String),
    });
    expect(await prisma.group.findUniqueOrThrow({ where: { id: personalGroup.id } })).toMatchObject({
      ownerId: serverAdmin.user.id,
      personal: false,
      deletedAt: null,
    });
    expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).ownerId).toBe(serverAdmin.user.id);
    expect(await prisma.session.count({ where: { userId: account.user.id } })).toBe(0);
    await expectRequest(401, '/users/me', account);
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
  });

  it('deletes a user personal group data and keeps the account as a soft-deleted record', async () => {
    const account = await createAuthorizedAccount('delete-data-target');
    const personalGroup = await prisma.group.findFirstOrThrow({
      where: { ownerId: account.user.id, personal: true },
    });
    const fileGroupPath = join(tempDir, 'files', personalGroup.id);
    const storageGroupPath = join(tempDir, 'storage', personalGroup.id);
    await writeFile(join(fileGroupPath, 'keep.txt'), 'personal data');
    await writeFile(join(storageGroupPath, 'keep.jpg'), 'gallery data');
    const note = await prisma.note.create({
      data: {
        content: 'Delete this note',
        ownerId: account.user.id,
        groupId: personalGroup.id,
      },
    });
    const media = await prisma.media.create({
      data: {
        url: '/keep.jpg',
        path: `${personalGroup.id}/keep.jpg`,
        hash: 'delete-data-hash',
        stemKey: 'keep',
        ownerId: account.user.id,
        groupId: personalGroup.id,
      },
    });

    await expectRequest(200, `/users/${account.user.id}`, serverOwner, 'DELETE', {
      personalGroupAction: 'delete',
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: account.user.id } })).deletedAt).toBeInstanceOf(Date);
    expect((await prisma.group.findUniqueOrThrow({ where: { id: personalGroup.id } })).deletedAt).toBeInstanceOf(Date);
    expect(await prisma.note.findUnique({ where: { id: note.id } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: media.id } })).toBeNull();
    await expect(lstat(fileGroupPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(storageGroupPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const listed = (await (await request('/users', serverOwner)).json()) as { id: string }[];
    expect(listed.some((user) => user.id === account.user.id)).toBe(false);
  });
});

describe('session security', () => {
  it('rejects stale sign-ins and sessions for inactive accounts', async () => {
    const account = await createAuthorizedAccount('stale-login');
    const email = account.user.email;
    const before = await usersService.findByEmail(email);
    await prisma.user.update({ where: { id: account.user.id }, data: { disabledAt: new Date() } });
    await expectRequest(401, '/users/me', account);
    using lookup = vi.spyOn(usersService, 'findByEmail').mockResolvedValueOnce(before);
    await expect(authService.login({ email, password: 'test-password' })).rejects.toMatchObject({ status: 401 });
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('checks the bcrypt byte limit when setting and verifying passwords', async () => {
    const password = 'Aa1b' + 'é'.repeat(34);
    const email = 'password-bytes@example.test';
    await expectRequest(400, '/users', serverOwner, 'POST', { email, password: password + '1' });
    await expectRequest(201, '/users', serverOwner, 'POST', { email, password });
    const account = await authService.login({ email, password });
    await expect(authService.login({ email, password: password + '1' })).rejects.toMatchObject({ status: 401 });
    await expectRequest(400, '/users/me/password', account, 'POST', {
      currentPassword: password,
      newPassword: password + '1',
    });
  });

  it('stores hashed tokens, rotates them with a sliding expiry, and revokes a reused token family', async () => {
    await expectRequest(201, '/users', serverOwner, 'POST', {
      email: 'session-family@example.test',
      password: 'test-password',
      groupId: 'session-family',
    });
    const first = await authService.login(
      { email: 'session-family@example.test', password: 'test-password' },
      'Session test device'
    );
    const claims = jwtService.verify<{ sid: string; iat: number; exp: number; jti: string }>(first.refreshToken);
    expect(claims.exp - claims.iat).toBe(30 * 24 * 60 * 60);

    const stored = await prisma.session.findUniqueOrThrow({ where: { id: claims.sid } });
    expect(stored.tokenHash).toBe(createHash('sha256').update(first.refreshToken).digest('hex'));
    expect(stored.tokenHash).not.toBe(first.refreshToken);
    expect(stored.deviceLabel).toBe('Session test device');

    const previousExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const previousUse = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await prisma.session.update({
      where: { id: claims.sid },
      data: { expiresAt: previousExpiry, lastUsedAt: previousUse },
    });

    const listed = await expectRequest(200, '/auth/sessions', first);
    const sessions = (await listed.json()) as Record<string, unknown>[];
    expect(sessions).toEqual([
      expect.objectContaining({ id: claims.sid, deviceLabel: 'Session test device', isCurrent: true }),
    ]);
    expect(Object.keys(sessions[0]).sort()).toEqual([
      'createdAt',
      'deviceLabel',
      'expiresAt',
      'id',
      'isCurrent',
      'lastUsedAt',
    ]);

    const refreshedResponse = await expectRequest(200, '/auth/refresh', undefined, 'POST', {
      refreshToken: first.refreshToken,
    });
    expect(refreshedResponse.headers.get('cache-control')).toContain('no-store');
    const refreshed = (await refreshedResponse.json()) as Account;
    expect(refreshed.refreshToken).not.toBe(first.refreshToken);
    expect(refreshed.user).not.toHaveProperty('password');
    const refreshedClaims = jwtService.verify<{ sid: string; jti: string }>(refreshed.refreshToken);
    expect(refreshedClaims.sid).toBe(claims.sid);
    expect(refreshedClaims.jti).not.toBe(claims.jti);
    const rotated = await prisma.session.findUniqueOrThrow({ where: { id: claims.sid } });
    expect(rotated.tokenHash).toBe(createHash('sha256').update(refreshed.refreshToken).digest('hex'));
    expect(rotated.lastUsedAt.getTime()).toBeGreaterThan(previousUse.getTime());
    expect(rotated.expiresAt.getTime()).toBeGreaterThan(previousExpiry.getTime());

    const other = await authService.login({ email: first.user.email, password: 'test-password' }, 'Other device');
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: first.refreshToken });
    await expectRequest(401, `/users/${first.user.id}`, refreshed);
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: refreshed.refreshToken });
    await expectRequest(200, `/users/${other.user.id}`, other);
    const remaining = await request('/auth/sessions', other);
    expect(await remaining.json()).toEqual([expect.objectContaining({ deviceLabel: 'Other device', isCurrent: true })]);
  });

  it('revokes the family if the same refresh token is used concurrently', async () => {
    const account = await authService.login({ email: 'owner@example.test', password: 'test-password' });
    const responses = await Promise.all([
      request('/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken }),
      request('/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    const winner = (await responses.find((response) => response.status === 200)!.json()) as Account;
    await expectRequest(401, `/users/${account.user.id}`, winner);
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: winner.refreshToken });
  });

  it('restricts session revocation to the account and immediately revokes access', async () => {
    const credentials = { email: 'owner@example.test', password: 'test-password' };
    const current = await authService.login(credentials);
    const other = await authService.login(credentials);
    const outsiderSession = await authService.login({ email: 'editor@example.test', password: 'test-password' });
    const currentId = jwtService.verify<{ sid: string }>(current.accessToken).sid;
    const otherId = jwtService.verify<{ sid: string }>(other.accessToken).sid;
    const outsiderId = jwtService.verify<{ sid: string }>(outsiderSession.accessToken).sid;

    await expectRequest(404, `/auth/sessions/${outsiderId}`, current, 'DELETE');
    await expectRequest(200, `/users/${outsiderSession.user.id}`, outsiderSession);
    await expectRequest(204, `/auth/sessions/${otherId}`, current, 'DELETE');
    await expectRequest(401, `/users/${other.user.id}`, other);
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: other.refreshToken });
    await expectRequest(200, `/users/${current.user.id}`, current);
    await expectRequest(204, `/auth/sessions/${currentId}`, current, 'DELETE');
    await expectRequest(401, `/users/${current.user.id}`, current);
  });

  it('logs out only the current session and rejects expired or legacy sessions', async () => {
    const credentials = { email: 'reader@example.test', password: 'test-password' };
    const current = await authService.login(credentials);
    const other = await authService.login(credentials);
    await expectRequest(401, '/auth/logout', undefined, 'POST');
    await expectRequest(401, '/auth/sessions');
    await expectRequest(204, '/auth/logout', current, 'POST');
    await expectRequest(401, `/users/${current.user.id}`, current);
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: current.refreshToken });
    await expectRequest(200, `/users/${other.user.id}`, other);

    const legacy = jwtService.sign({ sub: other.user.id, email: other.user.email, role: 'user', typ: 'refresh' });
    await expect(authService.refresh({ refreshToken: legacy })).rejects.toMatchObject({ status: 401 });
    await expect(authService.refresh({ refreshToken: other.accessToken })).rejects.toMatchObject({ status: 401 });
    const legacyAccess = jwtService.sign({ sub: other.user.id, email: other.user.email, role: 'user', typ: 'access' });
    await expectRequest(401, `/users/${other.user.id}`, { accessToken: legacyAccess });
    const otherId = jwtService.verify<{ sid: string }>(other.accessToken).sid;
    await prisma.session.update({ where: { id: otherId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expectRequest(401, `/users/${other.user.id}`, other);
    await expect(authService.refresh({ refreshToken: other.refreshToken })).rejects.toMatchObject({ status: 401 });
  });
});
