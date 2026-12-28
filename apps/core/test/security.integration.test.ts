import { InternalServerErrorException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  AlbumResponse,
  AuthResponse as Account,
  FileEntryResponse,
  GalleryImagePageResponse,
  GalleryImageResponse,
  GalleryScanRequest,
  GalleryScanResponse,
  GalleryStatsResponse,
  ShelfInviteResponse,
  MediaInfoResponse,
  Prisma,
  SessionResponse,
  UserResponse,
  UserSearchResponse,
} from '@repo/shared/server';
import { compare } from 'bcrypt';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { link, lstat, mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { startCore, expectJson, expectStatus, httpRequest, importBuilt, uploadForm } from './core-fixture';

type NoteVersion = { id: string; updatedAt: string };
const fileTransfers = [
  ['/files', 'PATCH'],
  ['/files/copy', 'POST'],
] as const;

let prisma: import('../src/common/prisma.service').PrismaService;
let authService: import('../src/services/auth.service').AuthService;
let usersService: import('../src/services/users.service').UsersService;
let jwtService: JwtService;
let tempDir: string;
let baseUrl: string;
let serverOwner: Account;
let serverAdmin: Account;
let owner: Account;
let editor: Account;
let reader: Account;
let shelfAdmin: Account;
let outsider: Account;
let noteId: string;
let noteUpdatedAt: string;
let linkedAlbumId: string;
let linkedMediaId: string;

const findPersonalShelf = ({ user }: Account) =>
  prisma.shelf.findFirstOrThrow({ where: { ownerId: user.id, personal: true }, select: { id: true } });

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

const requestJson = (status: number, ...args: Parameters<typeof request>) => expectJson(status, request(...args));

const createAlbum = (name: string, fields: Partial<Prisma.AlbumUncheckedCreateInput> = {}) =>
  prisma.album.create({ data: { name, ownerId: owner.user.id, shelfId: 'shared-shelf', ...fields } });

const albumWithPhotos = (id: string) =>
  prisma.album.findUniqueOrThrow({ where: { id }, include: { media: { select: { id: true } } } });

const createEditableShelf = (id: string) =>
  prisma.shelf.create({
    data: { id, name: id, ownerId: owner.user.id, members: { create: { userId: editor.user.id, access: 'edit' } } },
  });

async function removeAlbums(ids: string[]) {
  const where = { id: { in: ids } };
  await prisma.album.updateMany({ where, data: { parentId: null } });
  await prisma.album.deleteMany({ where });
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

async function scanGallery(options?: GalleryScanRequest) {
  expect(await requestJson(201, '/gallery/scan', serverOwner, 'POST', options)).toMatchObject({ status: 'running' });
  return vi.waitUntil(
    async () => {
      const status: GalleryScanResponse = await requestJson(200, '/gallery/scan/status', serverOwner);
      return status.status === 'running' ? undefined : status;
    },
    { interval: 25, timeout: 15_000 }
  );
}

function uploadGalleryFile(
  actor: Account,
  fileName: string,
  content: string | Uint8Array,
  fields: { shelfId?: string; capturedAt?: string } = {}
): Promise<GalleryImageResponse> {
  return requestJson(201, '/gallery/photo', actor, 'POST', uploadForm(fileName, content, fields));
}

function uploadFile(actor: Account, fields: Record<string, string>, fileName: string, content: string) {
  return request('/files', actor, 'POST', uploadForm(fileName, content, fields, 'text/plain'));
}

async function fileViewerQuery(shelfId: string, fileUri: string) {
  const { token } = await requestJson(201, '/files/viewer-token', reader, 'POST', { shelfId, fileUri });
  return new URLSearchParams({ shelfId, fileUri, viewerToken: token });
}

const viewerRange = (status: number, query: URLSearchParams, range: string) =>
  expectRequest(status, '/files/download?' + query, undefined, 'GET', undefined, { Range: 'bytes=' + range });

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

beforeAll(async () => {
  vi.stubEnv('CORS_ORIGINS', 'https://allowed.example, https://second.example');
  const fixture = await startCore();
  const { app } = fixture;
  ({ prisma, tempDir, baseUrl } = fixture);
  const { AuthService } = await importBuilt('services/auth.service');
  const { UsersService } = await importBuilt('services/users.service');
  authService = app.get(AuthService);
  usersService = app.get(UsersService);
  jwtService = app.get(JwtService);

  serverOwner = await requestJson(201, '/setup', undefined, 'POST', {
    email: 'server-owner@example.test',
    password: 'Test-password1',
    name: 'Server owner',
    serverName: 'Test Stowfinch',
  });

  serverAdmin = await createAuthorizedAccount('server-admin', 'admin');
  owner = await createAuthorizedAccount('owner');
  editor = await createAuthorizedAccount('editor');
  reader = await createAuthorizedAccount('reader');
  shelfAdmin = await createAuthorizedAccount('shelf-admin');
  outsider = await createAuthorizedAccount('outsider');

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
  const ownerNote: NoteVersion = await requestJson(201, '/notes', owner, 'POST', {
    shelfId: 'shared-shelf',
    content: 'Owner note',
  });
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

  it('allows shelf members to read but rejects non-members', async () => {
    await expectRequest(200, '/shelves/shared-shelf', reader);
    await expectRequest(200, '/shelves/shared-shelf', editor);
    await expectRequest(401, '/shelves/shared-shelf', outsider);
  });

  it('lists shelf access and counts without exposing member profiles until opening the shelf', async () => {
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
    await expectRequest(403, '/shelves/shared-shelf', editor, 'PATCH', { name: 'Changed' });
  });

  it('only lets the server owner set retention and exposes just the period to signed-in users', async () => {
    const url = '/trash/retention';
    await expectRequest(401, url);
    expect(await requestJson(200, url, reader)).toEqual({ days: null });
    for (const actor of [reader, editor, outsider, owner, shelfAdmin, serverAdmin]) {
      await expectRequest(403, url, actor, 'PATCH', { days: 7 });
    }
    await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { galleryTrashRetentionDays: 7 });
    await expectRequest(400, url, serverOwner, 'PATCH', { days: 7, shelfId: 'shared-shelf' });
    for (const invalid of [0, -1, 0.5, 3651, true, '7']) {
      await expectRequest(400, url, serverOwner, 'PATCH', { days: invalid });
    }
    expect(await requestJson(200, url, serverOwner, 'PATCH', { days: 14 })).toEqual({ days: 14 });
    await expectRequest(400, url, serverOwner, 'PATCH', {});
    await expectRequest(403, url, serverAdmin, 'PATCH', { days: null });
    expect(await requestJson(200, url, reader)).toEqual({ days: 14 });
    await expectRequest(200, url, serverOwner, 'PATCH', { days: null });
    expect(await requestJson(200, url, shelfAdmin)).toEqual({ days: null });
  });

  it('validates shelf members during shelf creation', async () => {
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
  });

  it('rejects ambiguous personal shelf flags instead of hiding invitations', async () => {
    await expectRequest(400, '/shelves', owner, 'POST', { name: 'Invalid', personal: null });
    await expectRequest(400, '/shelves/shared-shelf', owner, 'PATCH', { personal: 'false' });
  });

  it('does not allow other members or pending invites in personal shelves', async () => {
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

  it('scopes file search to selected readable shelves before limiting results', async () => {
    const shelves = ['personal-owner', 'shared-shelf'];
    const uri = 'pane-match';
    for (const shelfId of shelves) await mkdir(join(tempDir, 'files', shelfId, uri), { recursive: true });
    const search = async (actor: Account, scope: string) =>
      requestJson(200, '/files/search?query=pane-match&' + scope, actor);
    for (const shelfId of shelves) {
      expect(await search(owner, 'limit=1&shelfIds=' + shelfId)).toEqual([
        expect.objectContaining({ shelfId, uri, isDirectory: true }),
      ]);
    }
    const both = 'shelfIds=personal-owner&shelfIds=shared-shelf';
    expect(await search(owner, both)).toHaveLength(2);
    expect(await search(reader, both)).toEqual([expect.objectContaining({ shelfId: 'shared-shelf' })]);
    expect(await search(reader, 'shelfIds=personal-owner')).toEqual([]);
    await writeFile(join(tempDir, 'files', 'shared-shelf', uri, 'Report.txt'), 'hello');
    expect(await requestJson(200, '/files/search?query=MATCH%2Frep&shelfIds=shared-shelf', reader)).toEqual([
      expect.objectContaining({ uri: 'pane-match/Report.txt', isDirectory: false }),
    ]);
    await expectRequest(404, '/files/all', owner, 'POST', {
      items: [{ shelfId: 'shared-shelf', path: 'missing-pane-folder' }],
    });
  });

  it('enforces read-only file access and allows shelf admins and owners to write', async () => {
    const shelfId = 'shared-shelf';
    const sourceUri = 'permission-source.txt';
    await writeFile(join(tempDir, 'files', shelfId, sourceUri), 'readable data');

    await expectRequest(201, '/files/all', reader, 'POST', { items: [{ shelfId, path: '' }] });
    await expectRequest(401, '/files/all', reader, 'POST', { items: [{ shelfId }, { shelfId: 'personal-owner' }] });
    await expectRequest(404, '/files/all', reader, 'POST', { items: [{ shelfId }, { shelfId: 'missing-shelf' }] });
    expect(await requestJson(200, '/files/search?query=permission-source.txt', reader)).toContainEqual(
      expect.objectContaining({ shelfId, uri: sourceUri })
    );
    const query = new URLSearchParams({ shelfId, fileUri: sourceUri });
    await expectRequest(200, `/files/info?${query}`, reader);
    const download = await expectRequest(200, `/files/download?${query}`, reader);
    expect(await download.text()).toBe('readable data');
    await expectRequest(200, `/files?${query}`, reader);

    const target = { shelfId, newPath: '', name: 'reader-target' };
    const transfer = { ...target, fileUri: sourceUri };
    const forbiddenWrites = await Promise.all([
      request('/files/folder', reader, 'POST', target),
      uploadFile(reader, target, 'reader.txt', 'reader data'),
      request('/files/upload-check', reader, 'POST', target),
      request('/files', reader, 'PATCH', { ...transfer, newPath: 'reader-folder' }),
      request('/files', reader, 'PATCH', transfer),
      request('/files/copy', reader, 'POST', transfer),
      request('/files', reader, 'DELETE', { shelfId, fileUri: sourceUri }),
      request('/files/folder', outsider, 'POST', target),
    ]);
    for (const response of forbiddenWrites) {
      expect(response.status, response.url).toBe(403);
      expect(await response.json()).toMatchObject({ message: 'api.shelvesAccessDenied' });
    }

    for (const [actor, folder] of [
      [shelfAdmin, 'admin-folder'],
      [owner, 'owner-folder'],
    ] as const) {
      await expectRequest(201, '/files/folder', actor, 'POST', { shelfId, newPath: '', name: folder });
      await expectRequest(200, '/files', actor, 'DELETE', { shelfId, fileUri: folder });
    }
  });

  it('keeps uploaded documents inert on both authenticated and viewer URLs', async () => {
    const shelfId = 'shared-shelf';
    for (const extension of ['html', 'svg', 'js', 'xml', 'jpg#1.html']) {
      const fileUri = 'viewer-document.' + extension;
      await writeFile(join(tempDir, 'files', shelfId, fileUri), 'document');
      const query = new URLSearchParams({ shelfId, fileUri });
      const viewer = await fileViewerQuery(shelfId, fileUri);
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
    const shelfId = 'shared-shelf';
    const fileUri = 'viewer-sample.txt';
    await writeFile(join(tempDir, 'files', shelfId, fileUri), '0123456789');

    const query = new URLSearchParams({ shelfId, fileUri });
    expect(await requestJson(200, `/files/info?${query}`, reader)).toMatchObject({
      mimeType: 'text/plain',
      name: fileUri,
      size: 10,
    });

    const full = await expectRequest(200, `/files/download?${query}`, reader);
    expect(full.headers.get('content-type')).toContain('text/plain');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe('10');
    expect(full.headers.get('content-disposition')).toContain('viewer-sample.txt');
    expect(full.headers.get('cache-control')).toContain('no-store');
    expect(full.headers.get('vary')).toContain('Origin');
    expect(full.headers.get('vary')).toContain('Authorization');

    const viewerQuery = await fileViewerQuery(shelfId, fileUri);
    // Viewer fallback is restricted to download routes and never overrides a valid bearer.
    await expectRequest(200, `/files/download?${viewerQuery}`, { accessToken: 'invalid' });
    await expectRequest(401, `/files/download?${viewerQuery}`, outsider);
    await expectRequest(401, `/files/info?${viewerQuery}`);
    const partial = await viewerRange(206, viewerQuery, '3-6');
    expect(partial.headers.get('content-range')).toBe('bytes 3-6/10');
    expect(partial.headers.get('cache-control')).toContain('no-store');
    expect(partial.headers.get('content-length')).toBe('4');
    expect(await partial.text()).toBe('3456');

    const unsatisfiable = await viewerRange(416, viewerQuery, '99-');
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10');

    const wrongFile = new URLSearchParams(viewerQuery);
    wrongFile.set('fileUri', 'other.txt');
    await expectRequest(401, `/files/download?${wrongFile}`);

    await writeFile(join(tempDir, 'storage', shelfId, 'linked-media.jpg'), 'media content');
    const main = await prisma.mediaFile.create({
      data: {
        mediaId: linkedMediaId,
        path: shelfId + '/linked-media.jpg',
        originalName: 'linked-media.jpg',
        hash: 'linked-media-hash',
        size: 13,
        displayable: true,
      },
    });
    const { token: mediaToken } = (await requestJson(
      201,
      `/gallery/photo/${linkedMediaId}/viewer-token`,
      owner,
      'POST'
    )) as { token: string };
    expect(jwtService.verify(mediaToken)).not.toHaveProperty('email');
    expect(jwtService.verify(mediaToken)).not.toHaveProperty('role');
    const media = await expectRequest(200, `/gallery/photo/${linkedMediaId}/file?viewerToken=${mediaToken}`);
    expect(media.headers.get('cache-control')).toContain('no-store');
    expect(await media.text()).toBe('media content');
    await writeFile(join(tempDir, 'storage', shelfId, 'linked-media.jpg'), 'replacement');
    await expectRequest(404, `/gallery/photo/${linkedMediaId}/file?viewerToken=${mediaToken}`);
    await prisma.mediaFile.delete({ where: { id: main.id } });
    await expectRequest(404, `/gallery/photo/${linkedMediaId}/file`, owner);
    await rm(join(tempDir, 'storage', shelfId, 'linked-media.jpg'), { force: true });
  });

  it('binds a viewer URL to the file that was opened', async () => {
    const shelfId = 'shared-shelf';
    const fileUri = 'viewer-replaced.txt';
    const file = join(tempDir, 'files', shelfId, fileUri);
    await writeFile(file, 'old');
    const query = await fileViewerQuery(shelfId, fileUri);
    await rename(file, file + '.old');
    await writeFile(file, 'new');
    await expectRequest(404, `/files/download?${query}`);
    const fresh = await fileViewerQuery(shelfId, fileUri);
    expect(await (await expectRequest(200, `/files/download?${fresh}`)).text()).toBe('new');
  });

  it('lets only the owner control availability while preserving owner recovery access', async () => {
    const shelfId = 'shared-shelf';
    const fileUri = 'availability-sample.txt';
    await writeFile(join(tempDir, 'files', shelfId, fileUri), 'available content');

    const viewerQuery = await fileViewerQuery(shelfId, fileUri);

    expect(await requestJson(200, '/server/state')).toEqual({ disabled: false, serverName: 'Test Stowfinch' });

    const counts = async () => ({
      users: await prisma.user.count(),
      sessions: await prisma.session.count(),
      shelves: await prisma.shelf.count(),
    });
    const countsBefore = await counts();
    const settingsBefore = await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });

    const expectDenied = async (disabled: boolean) => {
      for (const account of [serverAdmin, reader]) {
        expect(await requestJson(403, '/server/state', account, 'PATCH', { disabled })).toMatchObject({
          message: 'api.commonForbidden',
        });
      }
    };
    await expectDenied(true);

    expect(await requestJson(200, '/server/state', serverOwner, 'PATCH', { disabled: true })).toEqual({
      disabled: true,
      serverName: 'Test Stowfinch',
    });

    try {
      expect(await requestJson(200, '/server/state')).toEqual({ disabled: true, serverName: 'Test Stowfinch' });

      for (const path of ['/users/me', '/auth/sessions']) {
        for (const account of [serverAdmin, reader]) {
          expect(await requestJson(503, path, account)).toMatchObject({ message: 'api.serverDisabled' });
        }
        await expectRequest(200, path, serverOwner);
      }
      await expectDenied(false);

      expect(await counts()).toEqual(countsBefore);
      expect((await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).maxUploadSize).toBe(
        settingsBefore.maxUploadSize
      );
      expect(await readFile(join(tempDir, 'files', shelfId, fileUri), 'utf8')).toBe('available content');

      for (const account of [serverAdmin, reader]) {
        await expect(
          authService.login({ email: account.user.email, password: 'Test-password1' })
        ).rejects.toMatchObject({ status: 503, response: { message: 'api.serverDisabled' } });
        await expect(authService.refresh({ refreshToken: account.refreshToken })).rejects.toMatchObject({
          status: 503,
          response: { message: 'api.serverDisabled' },
        });
      }

      const ownerSession = {
        user: { id: serverOwner.user.id, role: 'owner' },
        server: { disabled: true, serverName: 'Test Stowfinch' },
      };
      await expect(
        authService.login({ email: serverOwner.user.email, password: 'Test-password1' })
      ).resolves.toMatchObject(ownerSession);
      await expect(authService.refresh({ refreshToken: serverOwner.refreshToken })).resolves.toMatchObject(
        ownerSession
      );

      expect(await requestJson(503, `/files/download?${viewerQuery}`)).toMatchObject({ message: 'api.serverDisabled' });
    } finally {
      expect(await requestJson(200, '/server/state', serverOwner, 'PATCH', { disabled: false })).toEqual({
        disabled: false,
        serverName: 'Test Stowfinch',
      });
    }

    for (const account of [serverAdmin, reader]) {
      await expect(authService.refresh({ refreshToken: account.refreshToken })).resolves.toMatchObject({
        user: { id: account.user.id, role: account.user.role },
      });
    }
    const viewer = await expectRequest(200, `/files/download?${viewerQuery}`);
    expect(await viewer.text()).toBe('available content');
    await rm(join(tempDir, 'files', shelfId, fileUri), { force: true });
  });

  it('keeps files and folders private in Trash and restores collisions without overwriting', async () => {
    const shelfId = 'shared-shelf';
    const root = join(tempDir, 'files', shelfId);
    const fileUri = 'recover-me.txt';
    await writeFile(join(root, fileUri), 'original');
    await expectRequest(400, '/files', editor, 'DELETE', { shelfId, fileUri: '.' });
    await expectRequest(200, '/files', editor, 'DELETE', { shelfId, fileUri });
    const file = await prisma.trashedFile.findFirstOrThrow({ where: { shelfId, originalPath: fileUri } });
    expect(file).toMatchObject({ deletedBy: editor.user.id, deletedAt: expect.any(Date), isDirectory: false });
    expect(await requestJson(200, '/files/search?query=recover-me', editor)).toEqual([]);
    expect(await requestJson(201, '/files/all', editor, 'POST', { items: [{ shelfId, path: '' }] })).not.toContainEqual(
      expect.objectContaining({ name: fileUri })
    );
    const scope = { shelfIds: [shelfId], section: 'files', skip: 0 };
    expect(await requestJson(201, '/trash/page', outsider, 'POST', scope)).toEqual({ counts: [], items: [] });
    expect((await requestJson(201, '/trash/page', reader, 'POST', scope)).items).toContainEqual(
      expect.objectContaining({ id: file.id, name: fileUri, size: 8 })
    );
    await writeFile(join(root, fileUri), 'replacement');
    const restore = { shelfIds: [shelfId], ids: [file.id], kind: 'file', action: 'restore' };
    await expectRequest(403, '/trash', reader, 'PATCH', restore);
    expect(await requestJson(200, '/trash', editor, 'PATCH', restore)).toMatchObject({ count: 1, renamed: 1 });
    expect(await readFile(join(root, fileUri), 'utf8')).toBe('replacement');
    expect(await readFile(join(root, 'recover-me (1).txt'), 'utf8')).toBe('original');

    await mkdir(join(root, 'folder-trash'));
    await writeFile(join(root, 'folder-trash', 'nested.txt'), 'nested');
    await expectRequest(200, '/files', editor, 'DELETE', { shelfId, fileUri: 'folder-trash' });
    const folder = await prisma.trashedFile.findFirstOrThrow({ where: { shelfId, originalPath: 'folder-trash' } });
    const stored = join(tempDir, 'files', '_trash', shelfId, folder.id);
    expect(await readFile(join(stored, 'nested.txt'), 'utf8')).toBe('nested');
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: [], action: 'purge' });
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: undefined, action: 'purge' });
    await expectRequest(400, '/trash', editor, 'PATCH', { ...restore, ids: 'all', shelfIds: [], action: 'purge' });
    await expectRequest(403, '/trash', reader, 'PATCH', { ...restore, ids: 'all', action: 'purge' });
    expect(await readFile(join(stored, 'nested.txt'), 'utf8')).toBe('nested');
    await expectRequest(200, '/trash', editor, 'PATCH', { ...restore, ids: [folder.id], action: 'purge' });
    await expect(lstat(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await prisma.trashedFile.findUnique({ where: { id: folder.id } })).toBeNull();
  });

  it('previews a specific trashed file even after its original path is reused', async () => {
    const shelfId = 'shared-shelf';
    const fileUri = 'trashed-preview.txt';
    const livePath = join(tempDir, 'files', shelfId, fileUri);
    await writeFile(livePath, 'original');
    await expectRequest(200, '/files', editor, 'DELETE', { shelfId, fileUri });
    await writeFile(livePath, 'replacement');
    const entry = await prisma.trashedFile.findFirstOrThrow({ where: { shelfId, originalPath: fileUri } });
    const target = { shelfId, fileUri, trashId: entry.id };
    const query = new URLSearchParams(target);
    expect(await requestJson(200, '/files/info?' + query, reader)).toMatchObject({
      name: fileUri,
      uri: fileUri,
      mimeType: 'text/plain',
      size: 8,
    });
    await expectRequest(401, '/files/download?' + query, outsider);
    await expectRequest(404, '/files/viewer-token', reader, 'POST', { ...target, fileUri: 'other.txt' });
    await expectRequest(400, '/files', editor, 'DELETE', target);
    const download = await expectRequest(200, '/files/download?' + query, reader);
    expect(await download.text()).toBe('original');
    expect(download.headers.get('content-disposition')).toContain(fileUri);
    expect(download.headers.get('content-type')).toContain('text/plain');
    const metadata = await requestJson(200, '/files?' + query, reader);
    expect(metadata).toMatchObject({ name: fileUri, size: 8, mimeType: 'text/plain' });
    expect(metadata).not.toHaveProperty('md5');
    expect(metadata).not.toHaveProperty('token');
    const { token, ...webMetadata } = await requestJson(201, '/files/viewer-token', reader, 'POST', target);
    expect(webMetadata).toEqual(metadata);
    query.set('viewerToken', token);
    const partial = await viewerRange(206, query, '1-3');
    expect(await partial.text()).toBe('rig');
    const liveQuery = await fileViewerQuery(shelfId, fileUri);
    liveQuery.set('trashId', entry.id);
    await expectRequest(401, '/files/download?' + liveQuery);
    const wrongTarget = new URLSearchParams(query);
    wrongTarget.delete('trashId');
    await expectRequest(401, '/files/download?' + wrongTarget);
    await expectRequest(200, '/trash', editor, 'PATCH', {
      shelfIds: [shelfId],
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

  it.each(['all', 'selected'])(
    'restores %s albums to their nearest surviving parent within one shelf',
    async (scope) => {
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
    }
  );

  it('reports readable note text and trash bytes without a storage scan', async () => {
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
    const createNote = (account: Account, content: string) =>
      request('/notes', account, 'POST', { shelfId: 'shared-shelf', content });
    const updateNote = (account: Account, id: string, updatedAt: string) =>
      request(`/notes/${id}`, account, 'PATCH', { content: 'Updated', updatedAt });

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

  it('uses shelf access for linked albums and media', async () => {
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
    expect(
      await readFile(join(tempDir, 'storage', 'shared-shelf', '_media', '2024', '05', 'holiday.cr2'), 'utf8')
    ).toBe('shelf upload data');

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
        where: { hash: createHash('sha256').update(content).digest('hex') },
      })
    ).toBe(2);
  });

  it('keeps albums and their media in one shelf', async ({ onTestFinished }) => {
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
      using lookup = vi.spyOn(prisma.album, 'findUnique').mockResolvedValueOnce(beforeMove);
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

  it('scans only known shelf roots and reports reserved or unknown roots', async () => {
    const shelfRoot = join(tempDir, 'storage', 'shared-shelf', 'collection', 'nested');
    const backupRoot = join(tempDir, 'storage', '_backups', 'source', 'photos');
    const unknownRoot = join(tempDir, 'storage', 'unknown-root');
    await Promise.all([
      mkdir(shelfRoot, { recursive: true }),
      mkdir(backupRoot, { recursive: true }),
      mkdir(unknownRoot, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(shelfRoot, 'scan-photo.bin'), 'scanned shelf data'),
      writeFile(join(shelfRoot, 'first-copy.bin'), 'new duplicate in one scan'),
      writeFile(join(shelfRoot, 'second-copy.bin'), 'new duplicate in one scan'),
      writeFile(join(shelfRoot, 'sidecar-photo.jpg'), 'image data'),
      writeFile(join(shelfRoot, 'sidecar-photo.jpg.xmp'), 'sidecar data'),
      writeFile(join(backupRoot, 'private-backup.bin'), 'reserved backup data'),
      writeFile(join(unknownRoot, 'unknown.bin'), 'unknown data'),
    ]);
    await link(join(backupRoot, 'private-backup.bin'), join(shelfRoot, 'linked-backup.bin'));

    await expectRequest(403, '/gallery/scan', editor, 'POST');
    await expectRequest(403, '/gallery/scan/status', editor);
    const report = await scanGallery();
    expect(report.status).toBe('completed');
    expect(report.reservedRoots).toEqual(expect.arrayContaining(['_backups']));
    expect(report.unknownRoots).toContain('unknown-root');
    expect(report.failures.length).toBe(0);
    expect(report.sidecarFiles).toBeGreaterThan(0);
    expect(report.imageFiles + report.sidecarFiles + report.otherFiles).toBe(report.totalFiles);
    expect(await prisma.mediaFile.findFirst({ where: { originalName: 'linked-backup.bin' } })).toBeNull();
    expect(
      await prisma.mediaFile.count({
        where: { originalName: { in: ['first-copy.bin', 'second-copy.bin'] }, available: true },
      })
    ).toBe(1);

    const indexed = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-shelf/collection/nested/scan-photo.bin' },
      include: { media: true },
    });
    const scannedMediaId = indexed.media.id;
    expect(indexed.media.shelfId).toBe('shared-shelf');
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
    const movedPath = join(tempDir, 'storage', 'shared-shelf', 'collection', 'scan-photo.bin');
    await rename(join(shelfRoot, 'scan-photo.bin'), movedPath);

    const movedReport = await scanGallery();
    expect(movedReport.movedFiles).toBeGreaterThan(0);
    const moved = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-shelf/collection/scan-photo.bin' },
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
      where: { path: 'shared-shelf/collection/scan-photo.bin' },
    });
    expect(rebuilt.mediaId).toBe(scannedMediaId);

    const incrementalReport = await scanGallery();
    expect(incrementalReport.skippedFiles).toBeGreaterThan(0);

    await writeFile(movedPath, 'changed scanned shelf data with a different size');
    const changedReport = await scanGallery();
    expect(changedReport.indexedFiles).toBeGreaterThan(0);
    const changed = await prisma.mediaFile.findFirstOrThrow({
      where: { path: 'shared-shelf/collection/scan-photo.bin' },
    });
    expect(changed.mediaId).toBe(scannedMediaId);
    expect(changed.hash).toBe(
      createHash('sha256').update('changed scanned shelf data with a different size').digest('hex')
    );

    await rm(movedPath, { force: true });
    await scanGallery();
    const unavailable = await prisma.mediaFile.findFirstOrThrow({ where: { id: changed.id } });
    expect(unavailable.available).toBe(false);
    expect(await prisma.media.findUnique({ where: { id: scannedMediaId } })).not.toBeNull();
  }, 120_000);

  it('supports index, organization, reset, and reset-and-organize scans safely', async () => {
    const spa84StorageRoot = join(tempDir, 'storage', 'shared-shelf');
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
      where: { path: 'shared-shelf/spa84-index/spa84-sidecar.jpg' },
      include: { media: { include: { files: true } } },
    });
    const sidecarMediaId = sidecarMain.media.id;
    const sidecarFileIds = sidecarMain.media.files.map((file) => file.id).sort();

    const collisionFiles = await prisma.mediaFile.findMany({
      where: {
        originalName: 'spa84-collision.bin',
        media: { shelfId: 'shared-shelf' },
        path: {
          in: [
            'shared-shelf/spa84-collision-a/spa84-collision.bin',
            'shared-shelf/spa84-collision-b/spa84-collision.bin',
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
      where: { path: 'shared-shelf/spa84-failure/spa84-failure.jpg' },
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
      where: { path: 'shared-shelf/spa84-partial/spa84-partial.bin' },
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

    const partialTargetStored = 'shared-shelf/_media/2023/04/spa84-partial.bin';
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
    expect(organizedReport.failures.length).toBeGreaterThan(0);

    const storedAbsolute = (storedPath: string) => join(tempDir, 'storage', ...storedPath.split('/'));
    const { mediaFileVersion } = await importBuilt('common/media-assets');
    const expectPair = async (id: string, fileIds: string[], path: string) => {
      const media = await prisma.media.findUniqueOrThrow({ where: { id }, include: { files: true } });
      expect(media.path).toBe(path);
      expect(media.files.map((file) => file.id).sort()).toEqual(fileIds);
      expect(media.files.map((file) => file.path).sort()).toEqual([path, path + '.xmp']);
      for (const file of media.files) {
        const stats = await lstat(storedAbsolute(file.path), { bigint: true });
        expect(stats.isFile()).toBe(true);
        expect(file.fileVersion).toBe(mediaFileVersion(stats));
      }
    };
    await expectPair(sidecarMediaId, sidecarFileIds, 'shared-shelf/_media/2023/04/spa84-sidecar.jpg');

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
        'shared-shelf/_media/2023/04/spa84-collision.bin',
        'shared-shelf/_media/2023/04/spa84-collision (1).bin',
      ])
    );
    expect(organizedCollisions.flatMap((media) => media.files.map((file) => file.id)).sort()).toEqual(
      collisionItems.map((item) => item.fileId).sort()
    );
    for (const media of organizedCollisions) {
      expect(media.files).toHaveLength(1);
      expect(media.files[0].path).toBe(media.path);
      expect((await lstat(storedAbsolute(media.path))).isFile()).toBe(true);
    }

    await expectPair(failureMediaId, failureFileIds, 'shared-shelf/spa84-failure/spa84-failure.jpg');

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
    expect(retryReport.failures.length).toBe(0);
    expect(retryReport.movedItems).toBeGreaterThan(0);

    await expectPair(failureMediaId, failureFileIds, 'shared-shelf/_media/2023/04/spa84-failure.jpg');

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
        where: { path: 'shared-shelf/spa84-reset/spa84-reset.jpg' },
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
        media: { shelfId: 'shared-shelf' },
      },
      include: { media: { include: { files: true } } },
    });
    expect(resetOrganizedMain.path.startsWith('shared-shelf/_media/')).toBe(true);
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

  it('returns gallery stats and lists only from shelves the caller can read', async () => {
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
    expect(gallery.items.length).toBeGreaterThan(0);
    expect(gallery.items.every((item) => item.shelfId === 'shared-shelf')).toBe(true);
  });

  it('only accepts private, pending HTTPS backup pairs and never exposes their keys or paths', async () => {
    const config = {
      schedule: '0 2 * * *',
      copyPhotos: true,
      sourceServerLabel: 'Source',
      sourceServerBaseUrl: 'https://source.example.test',
      sourceServerKey: 'source-layout',
      destinationServerLabel: 'Destination',
      destinationServerBaseUrl: 'https://destination.example.test',
      destinationServerKey: 'destination-layout',
    };
    await expectRequest(401, '/backups/outgoing', shelfAdmin, 'POST', config);
    await expectRequest(401, '/backups', owner);
    expect(await requestJson(201, '/files/storage', serverAdmin, 'POST')).toHaveProperty('backups');
    expect(await requestJson(200, '/files/storage', shelfAdmin)).not.toHaveProperty('backups');
    expect(await requestJson(201, '/files/storage', owner, 'POST')).not.toHaveProperty('backups');
    await expectRequest(400, '/backups/outgoing', serverAdmin, 'POST', {
      ...config,
      destinationServerBaseUrl: 'http://receiver.example.test',
    });
    await expectRequest(400, '/backups/outgoing', serverAdmin, 'POST', {
      ...config,
      destinationPath: '/unrelated',
    });
    await expectRequest(400, '/backups/incoming', serverAdmin, 'POST', config);
    const outgoing = await requestJson(201, '/backups/outgoing', serverOwner, 'POST', config);
    expect(outgoing).toMatchObject({ pending: true, nextRunAt: null, publicKey: expect.any(String) });
    expect(outgoing).not.toHaveProperty('destinationPath');
    expect(outgoing).not.toHaveProperty('sealedKey');
    expect(outgoing).not.toHaveProperty('peerKey');
    await expectRequest(409, '/backups/outgoing', serverAdmin, 'POST', config);
    await expectRequest(409, `/backups/${outgoing.id}/trigger`, serverAdmin, 'POST');
    await expectRequest(403, '/backups/peer', undefined, 'POST', {});
    await prisma.backup.update({ where: { id: outgoing.id }, data: { lastError: 'private path' } });
    const records = await requestJson(200, '/backups', serverAdmin);
    expect(records).toContainEqual(expect.objectContaining({ id: outgoing.id, lastError: 'api.backup.syncFailed' }));
    expect(JSON.stringify(records)).not.toContain('sealedKey');
  });

  it('validates request bodies and rejects non-whitelisted fields', async () => {
    await expectRequest(400, '/gallery/scan', serverOwner, 'POST', {
      mode: 'index',
      reset: 'yes',
    });
    await expectRequest(400, '/notes', editor, 'POST', { shelfId: 'shared-shelf' });
    await expectRequest(400, '/gallery?condensed=true', editor);
    await expectRequest(404, '/gallery/reset-and-scan', serverOwner, 'POST', { mode: 'index' });
    await expectRequest(400, '/notes', editor, 'POST', {
      shelfId: 'shared-shelf',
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
    for (const origin of ['https://allowed.example', 'https://second.example', 'http://localhost:8081']) {
      const response = await request('/notes', editor, 'GET', undefined, { Origin: origin });
      expect(response.headers.get('access-control-allow-origin')).toBe(
        origin === 'http://localhost:8081' ? null : origin
      );
    }
  });

  it('logs compact requests by severity without headers, query strings or bodies', async () => {
    const { AppLogger } = await importBuilt('common/app-logger');
    const logger = new AppLogger({ colors: false, forceConsole: true, logLevels: ['log'] });
    using stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    using stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    using _now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    using _findAll = vi.spyOn(usersService, 'findAll').mockRejectedValueOnce(new InternalServerErrorException());
    Logger.overrideLogger(logger);
    try {
      await expectRequest(201, '/notes?sensitiveQuery=secret-query', editor, 'POST', {
        shelfId: 'shared-shelf',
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
    }
  });

  it('hides unexpected exceptions and raw HTTP errors from clients', async () => {
    using findAll = vi.spyOn(usersService, 'findAll');
    for (const error of [new InternalServerErrorException('private path'), new Error('private path')]) {
      findAll.mockRejectedValueOnce(error);
      const body = await requestJson(500, '/users', serverOwner);
      expect(body).toMatchObject({ statusCode: 500, message: 'api.commonInternalServerError' });
      expect(JSON.stringify(body)).not.toContain('private path');
    }
  });

  it('returns a stable key without framework text or query parameters for missing routes', async () => {
    const body = await requestJson(404, '/unknown-route?token=private', owner);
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

    expect(
      await requestJson(
        429,
        '/auth/login',
        undefined,
        'POST',
        {
          email: 'owner@example.test',
          password: 'wrong-password',
        },
        { 'X-Forwarded-For': '203.0.113.1' }
      )
    ).toMatchObject({
      statusCode: 429,
      message: 'api.commonTooManyRequests',
    });

    await expectRequest(200, '/notes', editor);
  });

  it('rejects traversal, absolute paths, and invalid shelf IDs across file operations', async () => {
    const shelfId = 'shared-shelf';
    await writeFile(join(tempDir, 'files', shelfId, 'source.txt'), 'shelf data');
    const query = (fileUri: string, id = shelfId) => new URLSearchParams({ shelfId: id, fileUri });
    const body = { shelfId, fileUri: 'source.txt', newPath: '', name: 'target.txt' };
    const upload = uploadForm('file.txt', 'data', { shelfId, newPath: '..\\outside', name: 'upload' });

    const responses = await Promise.all([
      request(`/files?${query('../sentinel.txt')}`, owner),
      request(`/files/info?${query('..\\sentinel.txt')}`, owner),
      request(`/files/download?${query('../../sentinel.txt')}`, owner),
      request(`/files/download?${query('/etc/passwd')}`, owner),
      request(`/files/download?${query('C:\\Windows\\file.txt')}`, owner),
      request(`/files/download?${query('%252e%252e%252fsentinel.txt')}`, owner),
      request(`/files?${query('source.txt', '../other')}`, owner),
      request('/files/all', owner, 'POST', { items: [{ shelfId, path: '../other' }] }),
      request('/files/folder', owner, 'POST', { shelfId, newPath: '', name: '../other' }),
      request('/files', owner, 'POST', upload),
      request('/files', owner, 'PATCH', { ...body, fileUri: '../sentinel.txt' }),
      request('/files', owner, 'PATCH', { ...body, newPath: '../other' }),
      request('/files', owner, 'PATCH', { ...body, fileUri: 'missing.txt', newPath: '../other' }),
      request('/files/copy', owner, 'POST', { ...body, fileUri: '../sentinel.txt' }),
      request('/files/copy', owner, 'POST', { ...body, newPath: '..\\other' }),
      request('/files/copy', owner, 'POST', { ...body, fileUri: 'missing.txt', newPath: '..\\other' }),
      request('/files', owner, 'DELETE', { shelfId, fileUri: '../sentinel.txt' }),
    ]);

    for (const response of responses) {
      expect(response.status, response.url).toBe(400);
      expect(await response.json()).toMatchObject({ message: 'api.filesInvalidPath' });
    }
    expect(await readFile(join(tempDir, 'sentinel.txt'), 'utf8')).toBe('private test data');
    await expectRequest(404, `/files?${query('source.txt', 'missing-shelf')}`, owner);
  });

  it('reserves adoption of existing data directories for server administrators', async () => {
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

  it.skipIf(process.platform !== 'win32')(
    'rejects a differently cased ID for an existing shelf directory',
    async () => {
      expect(
        await requestJson(400, '/shelves', owner, 'POST', {
          id: 'SHARED-SHELF',
          name: 'Unsafe alias',
        })
      ).toMatchObject({ message: 'api.filesInvalidPath' });
    }
  );

  it('validates uploads and handles rename, replace, and skip collisions without leaking paths', async () => {
    const shelfId = 'shared-shelf';
    const pathPrefix = 'safe-uploads';
    const destination = { shelfId, newPath: pathPrefix };
    const uploadReport = (content: string, conflict?: string) =>
      uploadFile(owner, { ...destination, name: 'report.txt', ...(conflict && { conflict }) }, 'report.txt', content);
    const checkUpload = (name: string) =>
      requestJson(201, '/files/upload-check', owner, 'POST', { ...destination, name });

    const firstBody = await expectJson(201, uploadReport('first', 'rename'));
    expect(firstBody).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
      file: { uri: 'safe-uploads/report.txt', shelfId, name: 'report.txt', size: 5 },
    });
    expect(firstBody.file).not.toHaveProperty('md5');
    expect(JSON.stringify(firstBody)).not.toContain(tempDir.replace(/\\/g, '\\\\'));

    expect(await checkUpload('available.txt')).toMatchObject({
      collision: false,
      suggestedName: 'available.txt',
      canReplace: true,
    });

    expect(await expectJson(409, uploadReport('collision'))).toMatchObject({ message: 'api.filesUploadCollision' });

    expect(await checkUpload('report.txt')).toMatchObject({
      collision: true,
      suggestedName: 'report (1).txt',
      canReplace: true,
    });

    await mkdir(join(tempDir, 'files', shelfId, pathPrefix, 'folder-name'), { recursive: true });
    expect(await checkUpload('folder-name')).toMatchObject({
      collision: true,
      suggestedName: 'folder-name (1)',
      canReplace: false,
    });

    expect(await expectJson(201, uploadReport('second', 'rename'))).toMatchObject({
      filePath: 'safe-uploads/report (1).txt',
      skipped: false,
      file: { uri: 'safe-uploads/report (1).txt' },
    });
    expect(await readFile(join(tempDir, 'files', shelfId, pathPrefix, 'report (1).txt'), 'utf8')).toBe('second');

    expect(await expectJson(201, uploadReport('replacement', 'replace'))).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
    });
    expect(await readFile(join(tempDir, 'files', shelfId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const skipped = await expectJson(201, uploadReport('ignored', 'skip'));
    expect(skipped).toMatchObject({
      message: 'api.filesUploadSkipped',
      filePath: 'safe-uploads/report.txt',
      file: { name: 'report.txt', size: 11 },
      skipped: true,
    });
    expect(skipped.file).not.toHaveProperty('md5');
    expect(await readFile(join(tempDir, 'files', shelfId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const missing = new FormData();
    missing.append('shelfId', shelfId);
    missing.append('newPath', pathPrefix);
    missing.append('name', 'missing.txt');
    expect(await requestJson(400, '/files', owner, 'POST', missing)).toMatchObject({
      message: 'api.filesFileRequired',
    });

    const originalSettings = await requestJson(200, '/settings', serverOwner);
    await expectRequest(200, '/settings', serverOwner, 'PATCH', { ...originalSettings, maxUploadSize: 128 });
    try {
      expect(
        await expectJson(
          413,
          uploadFile(owner, { shelfId, newPath: pathPrefix, name: 'too-large.txt' }, 'too-large.txt', 'x'.repeat(129))
        )
      ).toMatchObject({ message: 'api.filesUploadTooLarge', params: { maxBytes: 128 } });
      expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
    } finally {
      await expectRequest(200, '/settings', serverOwner, 'PATCH', originalSettings);
    }
  });

  it('removes staged files when validation rejects the upload before the controller runs', async () => {
    const fields = { shelfId: 'shared-shelf', newPath: '', unexpected: 'invalid' };
    await expectStatus(400, uploadFile(owner, fields, 'invalid.txt', 'private'));
    await expectStatus(
      400,
      uploadFile(owner, { ...fields, name: 'invalid', conflict: 'skip' }, 'invalid.txt', 'private')
    );
    expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
  });

  it('lets an editor create, read, move, copy and remove files using relative paths', async () => {
    const shelfId = 'shared-shelf';
    expect(
      await requestJson(201, '/files/folder', editor, 'POST', { shelfId, newPath: '', name: 'work' })
    ).toMatchObject({ folderDir: 'work' });
    const rootQuery = new URLSearchParams({ shelfId, fileUri: '' });
    expect(await requestJson(200, `/files/info?${rootQuery}`, owner)).toMatchObject({ uri: '', isDirectory: true });

    const upload = uploadForm('..\\safe.txt', 'uploaded data', { shelfId, newPath: 'work', name: 'safe.txt' });
    expect(await requestJson(201, '/files', editor, 'POST', upload)).toMatchObject({ filePath: 'work/safe.txt' });

    await expectStatus(
      201,
      uploadFile(owner, { shelfId, newPath: 'work', name: 'direct.txt' }, 'C:\\elsewhere\\direct.txt', 'direct')
    );

    expect(
      await requestJson(201, '/files/all', editor, 'POST', {
        items: [{ shelfId, path: 'work' }],
      })
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'safe.txt', uri: 'work/safe.txt' }),
        expect.objectContaining({ name: 'direct.txt', uri: 'work/direct.txt' }),
      ])
    );
    const query = new URLSearchParams({ shelfId, fileUri: 'work/safe.txt' });
    expect(await requestJson(200, `/files/info?${query}`, owner)).toMatchObject({ uri: 'work/safe.txt' });
    const download = await expectRequest(200, `/files/download?${query}`, owner);
    expect(await download.text()).toBe('uploaded data');
    expect(await requestJson(200, '/files/search?query=safe.txt', owner)).toContainEqual(
      expect.objectContaining({ shelfId, uri: 'work/safe.txt' })
    );

    await expectRequest(200, '/files', editor, 'PATCH', {
      shelfId,
      fileUri: 'work/safe.txt',
      newPath: 'work',
      name: 'moved.txt',
    });
    await expectRequest(201, '/files/copy', editor, 'POST', {
      shelfId,
      fileUri: 'work/moved.txt',
      newPath: '',
      name: 'copied.txt',
    });
    expect(await readFile(join(tempDir, 'files', shelfId, 'copied.txt'), 'utf8')).toBe('uploaded data');
    await expectRequest(200, '/files', editor, 'DELETE', { shelfId, fileUri: 'copied.txt' });
  });

  it('pages folders first across shelves with deterministic ties and metadata-only listings', async () => {
    const items = ['shared-shelf', 'personal-owner'].map((shelfId) => ({ shelfId, path: 'paged' }));
    for (const { shelfId } of items) {
      const directory = join(tempDir, 'files', shelfId, 'paged');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'same.txt'), 'abc');
    }
    const directory = join(tempDir, 'files', 'shared-shelf', 'paged');
    await mkdir(join(directory, 'z-folder'));
    await writeFile(join(directory, 'first.zip'), 'longest');
    await writeFile(join(directory, 'last.csv'), 'x');
    await utimes(join(directory, 'last.csv'), 100, 100);

    const list = (options: object): Promise<FileEntryResponse[]> =>
      requestJson(201, '/files/all', owner, 'POST', { items, ...options });
    const pages = await Promise.all([0, 2, 4, 6].map((skip) => list({ skip, take: 2, sort: 'size', order: -1 })));
    expect(pages.map((page) => page.length)).toEqual([2, 2, 1, 0]);
    expect(pages.flat().map((entry) => entry.name)).toEqual([
      'z-folder',
      'first.zip',
      'same.txt',
      'same.txt',
      'last.csv',
    ]);
    expect(pages[1].map((entry) => entry.shelfId)).toEqual(['personal-owner', 'shared-shelf']);
    expect(await list({ items: [...items].reverse(), skip: 2, take: 2, sort: 'size', order: -1 })).toEqual(pages[1]);
    expect(pages[0][1]).toMatchObject({ uri: 'paged/first.zip', size: 7 });
    expect(pages[0][1]).not.toHaveProperty('md5');
    expect(pages[0][1]).not.toHaveProperty('filePath');
    expect(pages[0][1]).not.toHaveProperty('stats');
    expect(pages[0][1].version).toMatch(/^[a-f0-9]{64}$/);
    const info = await request('/files/info?shelfId=shared-shelf&fileUri=paged/same.txt', owner);
    expect(await info.json()).toMatchObject({ md5: createHash('md5').update('abc').digest('hex') });
    expect(await list({ directoriesOnly: true })).toEqual([pages[0][0]]);
    for (const sort of ['date', 'type']) {
      expect((await list({ sort, skip: 1, take: 1 }))[0].name).toBe('last.csv');
    }
    expect((await list({ order: -1, take: 2 })).map((entry) => entry.name)).toEqual(['z-folder', 'same.txt']);
    for (const sort of ['name', 'type']) {
      for (const order of [1, -1]) {
        const all = await list({ sort, order });
        const limited = await list({
          items: items.map((item) => ({ ...item, take: 3 })),
          sort,
          order,
          skip: 1,
          take: 2,
        });
        expect(limited).toEqual(all.slice(1, 3));
      }
    }
    expect(await list({ items: [{ ...items[0], skip: null, take: '1' }] })).toEqual([pages[0][0]]);
    expect(await list({ items: [{ ...items[0], skip: 1, take: 1 }] })).toEqual([pages[0][1]]);
    for (const options of [{ skip: -1 }, { take: 1.5 }, { take: 201 }, { sort: 'unknown' }, { order: 0 }]) {
      await expectRequest(400, '/files/all', owner, 'POST', { items, ...options });
    }
  });

  it('streams a read-only selection as one ZIP and rejects invalid entries before streaming', async () => {
    const shelfId = 'shared-shelf';
    const dir = join(tempDir, 'files', shelfId, 'archive');
    const download = (status: number, items: string[], user = reader) =>
      expectRequest(status, '/files/archive', user, 'POST', { shelfId, source: 'files', items });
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
    const shelfId = 'shared-shelf';
    const shelfRoot = join(tempDir, 'files', shelfId);
    const outside = join(tempDir, 'outside');
    const inside = join(shelfRoot, 'inside-target');
    await mkdir(outside);
    await mkdir(inside);
    await writeFile(join(outside, 'outside-secret.txt'), 'outside data');
    await writeFile(join(inside, 'inside.txt'), 'inside data');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(outside, join(shelfRoot, 'outside-link'), linkType);
    await symlink(inside, join(shelfRoot, 'inside-link'), linkType);

    const entries: FileEntryResponse[] = await requestJson(201, '/files/all', owner, 'POST', {
      items: [{ shelfId, path: '' }],
    });
    expect(entries).not.toContainEqual(expect.objectContaining({ name: 'inside-link' }));
    expect(entries).not.toContainEqual(expect.objectContaining({ name: 'outside-link' }));
    const insideQuery = new URLSearchParams({ shelfId, fileUri: 'inside-link/inside.txt' });
    await expectRequest(400, `/files/download?${insideQuery}`, owner);

    const outsideQuery = new URLSearchParams({ shelfId, fileUri: 'outside-link/outside-secret.txt' });
    await expectRequest(400, `/files/download?${outsideQuery}`, owner);
    await expectRequest(400, '/files/folder', owner, 'POST', {
      shelfId,
      newPath: 'outside-link',
      name: 'forbidden',
    });
    for (const [endpoint, method] of fileTransfers) {
      await expectRequest(400, endpoint, owner, method, {
        shelfId,
        fileUri: 'source.txt',
        newPath: 'outside-link',
        name: 'forbidden.txt',
      });
    }
    const search = await request('/files/search?query=outside-secret', owner);
    expect(await search.json()).not.toContainEqual(expect.objectContaining({ shelfId }));
    expect(await readFile(join(outside, 'outside-secret.txt'), 'utf8')).toBe('outside data');

    await symlink(outside, join(inside, 'outside-child'), linkType);
    await expectRequest(400, '/files/archive', reader, 'POST', { shelfId, source: 'files', items: ['inside-target'] });
    await expectRequest(201, '/files/copy', owner, 'POST', {
      shelfId,
      fileUri: 'inside-target',
      newPath: '',
      name: 'inside-copy',
    });
    await expect(lstat(join(shelfRoot, 'inside-copy', 'outside-child'))).rejects.toMatchObject({ code: 'ENOENT' });
    const copied = await request('/files/all', owner, 'POST', {
      items: [{ shelfId, path: 'inside-copy' }],
    });
    expect(await copied.json()).toEqual([expect.objectContaining({ name: 'inside.txt' })]);
  });

  it('copies and moves between shelves without merging or replacing, updating both cached totals', async () => {
    const shelfId = 'personal-editor';
    const destinationShelfId = 'shared-shelf';
    const source = join(tempDir, 'files', shelfId, 'transfer');
    const target = join(tempDir, 'files', destinationShelfId, 'transfer');
    await mkdir(join(source, 'empty'), { recursive: true });
    await mkdir(join(target, 'transfer'), { recursive: true });
    await writeFile(join(source, 'file.txt'), 'abc');
    await writeFile(join(target, 'file.txt'), 'existing');
    const usage = async (refresh = false) => {
      const { shelves } = await requestJson(refresh ? 201 : 200, '/files/storage', editor, refresh ? 'POST' : 'GET');
      return [shelfId, destinationShelfId].map(
        (id) => shelves.find((shelf: { shelfId: string }) => shelf.shelfId === id).files
      );
    };
    const [before, other] = await usage(true);
    const dto = { shelfId, destinationShelfId, newPath: 'transfer', name: 'file.txt', fileUri: 'transfer/file.txt' };
    expect(await requestJson(201, '/files/copy', editor, 'POST', { ...dto, conflict: 'replace' })).toMatchObject({
      shelfId,
      destinationShelfId,
      fileUri: dto.fileUri,
      filePath: 'transfer/file (1).txt',
    });
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('abc');
    expect(await readFile(join(target, 'file.txt'), 'utf8')).toBe('existing');
    expect(await readFile(join(target, 'file (1).txt'), 'utf8')).toBe('abc');
    expect(await usage()).toEqual([before, { count: other.count + 1, bytes: other.bytes + 3 }]);

    // The destination has the same relative path as the source directory.
    expect(
      await requestJson(200, '/files', editor, 'PATCH', {
        ...dto,
        name: 'transfer',
        fileUri: 'transfer',
      })
    ).toMatchObject({
      shelfId,
      destinationShelfId,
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
    const reverse = { shelfId: destinationShelfId, destinationShelfId: shelfId, newPath: '', name: 'transfer' };
    await expectRequest(201, '/files/copy', editor, 'POST', { ...reverse, fileUri: 'transfer/transfer (1)' });
    expect(await readdir(join(source, 'empty'))).toEqual([]);
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('abc');
    expect(
      await requestJson(200, '/files', editor, 'PATCH', {
        ...reverse,
        fileUri: 'transfer/file (1).txt',
        newPath: 'transfer',
        name: 'file.txt',
        conflict: 'replace',
      })
    ).toMatchObject({ filePath: 'transfer/file (1).txt' });
    await expect(lstat(join(target, 'file (1).txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(source, 'file (1).txt'), 'utf8')).toBe('abc');
    expect(await usage()).toEqual(await usage(true));
  });

  it('requires edit access at both ends and preserves the whole source on an unsafe shelf transfer', async () => {
    const shelfId = 'shared-shelf';
    const destinationShelfId = 'personal-editor';
    const source = join(tempDir, 'files', shelfId, 'unsafe-tree');
    const target = join(tempDir, 'files', destinationShelfId);
    await mkdir(source);
    await mkdir(target, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'keep');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(join(tempDir, 'storage'), join(source, 'link'), linkType);
    await symlink(source, join(target, 'link'), linkType);
    try {
      for (const [endpoint, method] of fileTransfers) {
        const dto = { shelfId, destinationShelfId, fileUri: 'unsafe-tree', name: 'unsafe-tree', newPath: '' };
        await expectRequest(403, endpoint, reader, method, { ...dto, destinationShelfId: 'personal-reader' });
        await expectRequest(403, endpoint, reader, method, {
          ...dto,
          shelfId: 'personal-reader',
          destinationShelfId: shelfId,
        });
        await expectRequest(400, endpoint, editor, method, { ...dto, destinationShelfId: '../other' });
        await expectRequest(400, endpoint, editor, method, { ...dto, destinationShelfId: null });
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
    const shelfId = 'shared-shelf';
    const root = join(tempDir, 'files', shelfId, 'choices');
    await mkdir(join(root, 'folder.ext'), { recursive: true });
    await mkdir(join(root, 'folder.ext (1)'));
    await writeFile(join(root, 'original.txt'), 'original');
    await writeFile(join(root, 'incoming.txt'), 'incoming');
    const dto = { shelfId, fileUri: 'choices/incoming.txt', newPath: 'choices', name: 'original.txt' };
    for (const [endpoint, method] of fileTransfers) {
      expect(await requestJson(409, endpoint, editor, method, dto)).toMatchObject({
        message: 'api.filesUploadCollision',
      });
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
    expect(
      await requestJson(201, '/files/upload-check', editor, 'POST', {
        shelfId,
        newPath: 'choices',
        name: 'folder.ext',
        isDirectory: true,
      })
    ).toMatchObject({ collision: true, suggestedName: 'folder.ext (2)', canReplace: false });
    expect(
      await requestJson(201, '/files/copy', editor, 'POST', {
        ...dto,
        fileUri: 'choices/folder.ext',
        name: 'folder.ext',
        conflict: 'rename',
      })
    ).toMatchObject({ filePath: 'choices/folder.ext (2)' });
    await expectRequest(201, '/files/copy', editor, 'POST', { ...dto, conflict: 'replace' });
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('incoming');
    await writeFile(join(root, 'incoming.txt'), 'moved');
    await expectRequest(200, '/files', editor, 'PATCH', { ...dto, conflict: 'replace' });
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('moved');
    await expect(lstat(join(root, 'incoming.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serves browsing and uploads while a folder copy is in progress and keeps a late collision', async () => {
    const shelfId = 'shared-shelf';
    const root = join(tempDir, 'files', shelfId, 'slow-copy');
    await mkdir(join(root, 'source', 'nested'), { recursive: true });
    await writeFile(join(root, 'source', 'nested', 'file'), 'original');
    const dto = { shelfId, fileUri: 'slow-copy/source', newPath: 'slow-copy', name: 'result', conflict: 'rename' };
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
      expect(
        await requestJson(201, '/files/all', reader, 'POST', {
          items: [{ shelfId, path: dto.newPath }],
        })
      ).toMatchObject([{ name: 'source' }]);
      await expectStatus(201, uploadFile(owner, { shelfId, newPath: dto.newPath, name: dto.name }, 'result', 'new'));
    } finally {
      resume.resolve();
      await pending;
    }
    expect(await expectJson(201, pending)).toMatchObject({ filePath: 'slow-copy/result (1)' });
    expect(await readFile(join(root, 'result'), 'utf8')).toBe('new');
    expect(await readFile(join(root, 'result (1)', 'nested', 'file'), 'utf8')).toBe('original');
  });

  it('discards a partially staged folder after a copy error without changing either side', async () => {
    const shelfId = 'shared-shelf';
    const root = join(tempDir, 'files', shelfId, 'failed-copy');
    await mkdir(join(root, 'source'), { recursive: true });
    await writeFile(join(root, 'source', 'a'), 'first');
    await writeFile(join(root, 'source', 'b'), 'second');
    await writeFile(join(root, 'result'), 'existing');
    const copyFile = fs.promises.copyFile;
    using copy = vi.spyOn(fs.promises, 'copyFile');
    copy.mockImplementationOnce(copyFile).mockRejectedValueOnce(new Error('Interrupted copy'));
    await expectRequest(500, '/files/copy', editor, 'POST', {
      shelfId,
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
    const shelfId = 'shared-shelf';
    const newPath = 'replace-race';
    const root = join(tempDir, 'files', shelfId, newPath);
    await mkdir(root);
    await writeFile(join(root, 'source'), 'incoming');
    await writeFile(join(root, 'target'), 'original');
    const destination = { shelfId, newPath, name: 'target', conflict: 'replace' };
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
    const shelfId = 'shared-shelf';
    const destinationShelfId = 'personal-editor';
    const fileUri = 'move-race';
    const root = join(tempDir, 'files', shelfId, fileUri);
    await mkdir(root);
    await writeFile(join(root, 'source'), 'original');
    const where = { shelfId_userId: { shelfId, userId: editor.user.id } };
    const opendir = fs.promises.opendir;
    using scan = vi.spyOn(fs.promises, 'opendir');
    scan.mockImplementationOnce(async (...args) => {
      await expectRequest(409, '/files/folder', owner, 'POST', { shelfId, newPath: fileUri, name: 'late' });
      await prisma.shelfMember.update({ where, data: { access: 'read' } });
      return opendir(...args);
    });
    try {
      await expectRequest(403, '/files', editor, 'PATCH', {
        shelfId,
        destinationShelfId,
        fileUri,
        newPath: '',
        name: fileUri,
      });
    } finally {
      await prisma.shelfMember.update({ where, data: { access: 'edit' } });
    }
    expect(await readFile(join(root, 'source'), 'utf8')).toBe('original');
    await expect(lstat(join(tempDir, 'files', destinationShelfId, fileUri))).rejects.toMatchObject({ code: 'ENOENT' });
    await expectRequest(201, '/files/folder', editor, 'POST', { shelfId, newPath: fileUri, name: 'retry' });
  });

  it('returns actual paths for competing copies and moves alongside a failed item', async () => {
    const shelfId = 'shared-shelf';
    const root = join(tempDir, 'files', shelfId, 'bulk');
    await mkdir(root);
    for (const name of ['report.txt', 'report (1).txt', 'a', 'b']) await writeFile(join(root, name), name);
    const transfer = (source: string, method: string, status: number) =>
      expectRequest(status, method === 'POST' ? '/files/copy' : '/files', editor, method, {
        shelfId,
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
    const shelfId = 'shared-shelf';
    const folder = join(tempDir, 'files', shelfId, 'self');
    await mkdir(folder);
    for (const [endpoint, method] of fileTransfers) {
      const transfer = (fileUri: string, newPath: string, name = 'item') =>
        expectRequest(400, endpoint, editor, method, { shelfId, fileUri, newPath, name });
      await transfer('.', '');
      await transfer('self', 'self');
      await transfer('self', 'self\\nested/deep');
      await transfer('self', '', 'self/nested');
    }
    expect(await readdir(folder)).toEqual([]);
  });

  it('refuses hard-linked files in downloads, metadata, copies and searches', async () => {
    const shelfId = 'shared-shelf';
    const fileUri = 'another-shelf-link.txt';
    const other = join(tempDir, 'other-private.txt');
    const alias = join(tempDir, 'files', shelfId, fileUri);
    await writeFile(other, 'private');
    await link(other, alias);
    try {
      const query = new URLSearchParams({ shelfId, fileUri });
      await expectRequest(400, '/files/download?' + query, editor);
      await expectRequest(400, '/files/info?' + query, editor);
      await expectRequest(400, '/files/copy', editor, 'POST', { shelfId, fileUri, newPath: '', name: 'new' });
      expect(await requestJson(200, '/files/search?query=' + fileUri, editor)).toEqual([]);
    } finally {
      await rm(alias);
    }
  });

  it('does not merge a copied folder into an existing suffix containing an outside symlink', async () => {
    const shelfId = 'shared-shelf';
    const shelfRoot = join(tempDir, 'files', shelfId);
    const outside = join(tempDir, 'copy-outside');
    await mkdir(join(shelfRoot, 'copy-source', 'nested'), { recursive: true });
    await mkdir(join(shelfRoot, 'collision'));
    await mkdir(join(shelfRoot, 'collision (1)'));
    await mkdir(outside);
    await writeFile(join(shelfRoot, 'copy-source', 'nested', 'file.txt'), 'shelf data');
    await writeFile(join(outside, 'file.txt'), 'outside data');
    await symlink(
      outside,
      join(shelfRoot, 'collision (1)', 'nested'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    await expectRequest(201, '/files/copy', owner, 'POST', {
      shelfId,
      fileUri: 'copy-source',
      newPath: '',
      name: 'collision',
      conflict: 'rename',
    });
    expect(await readFile(join(shelfRoot, 'collision (2)', 'nested', 'file.txt'), 'utf8')).toBe('shelf data');
    expect(await readFile(join(outside, 'file.txt'), 'utf8')).toBe('outside data');
  });

  it('rejects edits and deletes of an owned note after shelf access is removed', async () => {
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

  it('restricts user creation roles to owner, hashes passwords, and omits password from responses', async () => {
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

    const changeRole = (role: 'admin' | 'user') =>
      requestJson(200, `/users/${outsider.user.id}`, serverOwner, 'PATCH', { role });
    expect(await changeRole('admin')).toMatchObject({ role: 'admin' });
    await expectRequest(403, `/users/${outsider.user.id}`, serverAdmin, 'PATCH', { name: 'Admin Vs Admin' });
    expect(await changeRole('user')).toMatchObject({ role: 'user' });

    await expectRequest(403, `/users/${outsider.user.id}`, serverOwner, 'PATCH', { role: 'owner' });
    await expectRequest(403, `/users/${serverOwner.user.id}`, serverOwner, 'PATCH', { role: 'admin' });

    expect(
      await requestJson(200, `/users/${outsider.user.id}`, serverAdmin, 'PATCH', {
        password: 'Rotated-by-admin-password1',
      })
    ).not.toHaveProperty('password');

    const storedOutsider = await prisma.user.findUniqueOrThrow({ where: { id: outsider.user.id } });
    expect(await compare('Rotated-by-admin-password1', storedOutsider.password)).toBe(true);
    await expect(
      authService.login({ email: 'outsider@example.test', password: 'Rotated-by-admin-password1' })
    ).resolves.toMatchObject({ user: { id: outsider.user.id } });
  });

  it('supports /users/me profile color updates and verified password changes', async () => {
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
});

describe('session security', () => {
  it('rejects stale sign-ins and sessions for inactive accounts', async () => {
    const account = await createAuthorizedAccount('stale-login');
    const email = account.user.email;
    const before = await usersService.findByEmail(email);
    await prisma.user.update({ where: { id: account.user.id }, data: { disabledAt: new Date() } });
    await expectRequest(401, '/users/me', account);
    using lookup = vi.spyOn(usersService, 'findByEmail').mockResolvedValueOnce(before);
    await expect(authService.login({ email, password: 'Test-password1' })).rejects.toMatchObject({ status: 401 });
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
      password: 'Test-password1',
      shelfId: 'session-family',
    });
    const first = await authService.login(
      { email: 'session-family@example.test', password: 'Test-password1' },
      'Session test device'
    );
    const claims = jwtService.verify<{ sid: string; iat: number; exp: number; jti: string }>(first.refreshToken);
    expect(claims.exp - claims.iat).toBe(30 * 24 * 60 * 60);

    const stored = await prisma.session.findUniqueOrThrow({ where: { id: claims.sid } });
    expect(stored.tokenHash).toBe(createHash('sha256').update(first.refreshToken).digest('hex'));
    expect(stored.deviceLabel).toBe('Session test device');

    const previousExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const previousUse = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await prisma.session.update({
      where: { id: claims.sid },
      data: { expiresAt: previousExpiry, lastUsedAt: previousUse },
    });

    const sessions: SessionResponse[] = await requestJson(200, '/auth/sessions', first);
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

    const other = await authService.login({ email: first.user.email, password: 'Test-password1' }, 'Other device');
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: first.refreshToken });
    await expectRequest(401, `/users/${first.user.id}`, refreshed);
    await expectRequest(401, '/auth/refresh', undefined, 'POST', { refreshToken: refreshed.refreshToken });
    await expectRequest(200, `/users/${other.user.id}`, other);
    const remaining = await request('/auth/sessions', other);
    expect(await remaining.json()).toEqual([expect.objectContaining({ deviceLabel: 'Other device', isCurrent: true })]);
  });

  it('revokes the family if the same refresh token is used concurrently', async () => {
    const account = await authService.login({ email: 'owner@example.test', password: 'Test-password1' });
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
    const credentials = { email: 'owner@example.test', password: 'Test-password1' };
    const current = await authService.login(credentials);
    const other = await authService.login(credentials);
    const outsiderSession = await authService.login({ email: 'editor@example.test', password: 'Test-password1' });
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
    const credentials = { email: 'reader@example.test', password: 'Test-password1' };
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
