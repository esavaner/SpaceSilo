import 'reflect-metadata';
import { type INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { compare } from 'bcrypt';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Account = { accessToken: string; refreshToken: string; user: { id: string; email: string; role?: string } };

const testDir = dirname(fileURLToPath(import.meta.url));
const sharedDir = resolve(testDir, '../../shared');
const buildDir = resolve(testDir, '../build');
let container: StartedPostgreSqlContainer | undefined;
let app: INestApplication | undefined;
let prisma: import('../src/common/prisma.service').PrismaService | undefined;
let authService: import('../src/services/auth.service').AuthService | undefined;
let usersService: import('../src/services/users.service').UsersService | undefined;
let jwtService: JwtService | undefined;
let parseCorsOrigins: typeof import('../src/common/env.validation').parseCorsOrigins;
let tempDir: string | undefined;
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

async function request(
  path: string,
  token?: string,
  method = 'GET',
  body?: object,
  extraHeaders?: Record<string, string>
) {
  return fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function acceptGroupInvite(account: Account, groupId: string) {
  const response = await request('/groups/invites', account.accessToken);
  expect(response.status).toBe(200);
  const invites = (await response.json()) as { id: string; groupId: string }[];
  const invite = invites.find((item) => item.groupId === groupId);
  expect(invite).toBeDefined();

  const accepted = await request(`/groups/invites/${invite!.id}/accept`, account.accessToken, 'POST');
  expect(accepted.status).toBe(200);
}

async function waitForGalleryScan(token: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await request('/gallery/scan/status', token);
    expect(response.status).toBe(200);
    const status = (await response.json()) as {
      status: 'running' | 'completed' | 'failed';
      mode: 'index' | 'index-and-organize';
      reset: boolean;
      failures: { path: string; messageKey: string }[];
      filesSeen: number;
      imageFiles: number;
      sidecarFiles: number;
      otherFiles: number;
      indexedFiles: number;
      movedFiles: number;
      movedItems: number;
      collisionRenamedItems: number;
      skippedFiles: number;
      skippedItems: number;
      failedFiles: number;
      failedItems: number;
      reservedRoots: string[];
      unknownRoots: string[];
    };
    if (status.status !== 'running') {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('Gallery scan did not finish in time.');
}

async function uploadGalleryFile(
  token: string,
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

  return fetch(`${baseUrl}/api/gallery/photo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

async function uploadFile(token: string, fields: Record<string, string>, fileName: string, content: string) {
  const form = new FormData();
  Object.entries(fields).forEach(([name, value]) => form.append(name, value));
  form.append('file', new Blob([content], { type: 'text/plain' }), fileName);

  return fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

async function createAuthorizedAccount(name: string): Promise<Account> {
  const response = await request('/users', serverOwner.accessToken, 'POST', {
    email: `${name}@example.test`,
    password: 'test-password',
    name,
    groupId: `personal-${name}`,
  });
  expect(response.status).toBe(201);
  const created = (await response.json()) as { id: string; email: string; role: string };
  const loggedIn = await authService!.login({ email: created.email, password: 'test-password' });
  return {
    accessToken: loggedIn.accessToken,
    refreshToken: loggedIn.refreshToken,
    user: { id: created.id, email: created.email, role: created.role },
  };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'spacesilo-test-'));
  container = await new PostgreSqlContainer('postgres:16')
    .withDatabase('spacesilo_test')
    .withUsername('test')
    .withPassword('test')
    .start();

  vi.stubEnv('DATABASE_URL', container.getConnectionUri());
  vi.stubEnv('FILES_PATH', join(tempDir, 'files'));
  vi.stubEnv('STORAGE_PATH', join(tempDir, 'storage'));
  vi.stubEnv('APPDATA_PATH', join(tempDir, 'appdata'));
  vi.stubEnv('JWT_SECRET', 'test-jwt-secret-that-is-at-least-32-chars');
  vi.stubEnv('CORS_ORIGINS', 'https://allowed.example, https://second.example');

  execFileSync(process.execPath, [join(sharedDir, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: sharedDir,
    env: process.env,
    stdio: 'inherit',
  });

  const { AppModule }: typeof import('../src/app.module') = await import(join(buildDir, 'app.module.js'));
  const { configureApp }: typeof import('../src/common/configure-app') = await import(
    join(buildDir, 'common/configure-app.js')
  );
  ({ parseCorsOrigins } = (await import(
    join(buildDir, 'common/env.validation.js')
  )) as typeof import('../src/common/env.validation'));
  const { PrismaService }: typeof import('../src/common/prisma.service') = await import(
    join(buildDir, 'common/prisma.service.js')
  );
  const { AuthService }: typeof import('../src/services/auth.service') = await import(
    join(buildDir, 'services/auth.service.js')
  );
  const { UsersService }: typeof import('../src/services/users.service') = await import(
    join(buildDir, 'services/users.service.js')
  );
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  prisma = app.get(PrismaService);
  authService = app.get(AuthService);
  usersService = app.get(UsersService);
  jwtService = app.get(JwtService);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();

  const setupResponse = await request('/setup', undefined, 'POST', {
    email: 'server-owner@example.test',
    password: 'test-password',
    name: 'Server owner',
    serverName: 'Test SpaceSilo',
  });
  expect(setupResponse.status).toBe(201);
  serverOwner = (await setupResponse.json()) as Account;

  const createPrivilegedAccount = async (name: string, role: 'admin'): Promise<Account> => {
    const created = await usersService!.create({
      email: `${name}@example.test`,
      password: 'test-password',
      name,
      groupId: `personal-${name}`,
    });
    const updated = await prisma!.user.update({ where: { id: created.id }, data: { role } });
    const loggedIn = await authService!.login({ email: updated.email, password: 'test-password' });
    return {
      accessToken: loggedIn.accessToken,
      refreshToken: loggedIn.refreshToken,
      user: { id: updated.id, email: updated.email, role },
    };
  };

  serverAdmin = await createPrivilegedAccount('server-admin', 'admin');
  owner = await createAuthorizedAccount('owner');
  editor = await createAuthorizedAccount('editor');
  reader = await createAuthorizedAccount('reader');
  groupAdmin = await createAuthorizedAccount('group-admin');
  outsider = await createAuthorizedAccount('outsider');

  const group = await request('/groups', owner.accessToken, 'POST', {
    id: 'shared-group',
    name: 'Shared',
    members: [
      { userId: editor.user.id, access: 'edit' },
      { userId: reader.user.id, access: 'read' },
      { userId: groupAdmin.user.id, access: 'admin' },
    ],
  });
  expect(group.status).toBe(201);
  await acceptGroupInvite(editor, 'shared-group');
  await acceptGroupInvite(reader, 'shared-group');
  await acceptGroupInvite(groupAdmin, 'shared-group');
  expect((await lstat(join(tempDir, 'storage', 'shared-group'))).isDirectory()).toBe(true);
  const note = await request('/notes', owner.accessToken, 'POST', {
    groupId: 'shared-group',
    content: 'Owner note',
  });
  expect(note.status).toBe(201);
  const ownerNote = (await note.json()) as { id: string; updatedAt: string };
  noteId = ownerNote.id;
  noteUpdatedAt = ownerNote.updatedAt;
  const linkedMedia = await prisma!.media.create({
    data: {
      url: '',
      path: 'shared-group/linked-media.jpg',
      hash: 'linked-media-hash',
      stemKey: 'linked-media',
      capturedAt: new Date(),
      ownerId: owner.user.id,
      groupId: 'shared-group',
    },
  });
  linkedMediaId = linkedMedia.id;
  const linkedAlbum = await prisma!.album.create({
    data: {
      name: 'Shared album',
      ownerId: owner.user.id,
      groupId: 'shared-group',
    },
  });
  linkedAlbumId = linkedAlbum.id;
  await writeFile(join(tempDir, 'sentinel.txt'), 'private test data');
}, 120_000);

afterAll(async () => {
  try {
    await app?.close();
    await prisma?.$disconnect();
  } finally {
    try {
      await container?.stop();
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }
}, 60_000);

describe('backend permissions', () => {
  it('rejects unauthenticated user management requests', async () => {
    expect((await request('/users')).status).toBe(401);
  });

  it('rejects tokens signed with a different secret', async () => {
    const forged = new JwtService({ secret: 'another-instance-secret-at-least-32-chars' }).sign({
      sub: serverOwner.user.id,
      email: serverOwner.user.email,
      role: 'owner',
      typ: 'access',
    });
    expect((await request('/users', forged)).status).toBe(401);
    expect((await request('/users', serverOwner.accessToken)).status).toBe(200);
  });

  it('allows group members to read but rejects non-members', async () => {
    expect((await request('/groups/shared-group', reader.accessToken)).status).toBe(200);
    expect((await request('/groups/shared-group', editor.accessToken)).status).toBe(200);
    expect((await request('/groups/shared-group', outsider.accessToken)).status).toBe(401);
  });

  it('rejects group changes by a non-owner member', async () => {
    expect((await request('/groups/shared-group', editor.accessToken, 'PATCH', { name: 'Changed' })).status).toBe(403);
  });

  it('validates group members during group creation', async () => {
    const missingUser = await request('/groups', owner.accessToken, 'POST', {
      id: 'invalid-members',
      name: 'Invalid members',
      members: [{ userId: 'missing-user', access: 'edit' }],
    });
    expect(missingUser.status).toBe(400);
    expect(await prisma!.group.findUnique({ where: { id: 'invalid-members' } })).toBeNull();

    const invalidAccess = await request('/groups', owner.accessToken, 'POST', {
      id: 'invalid-member-access',
      name: 'Invalid access',
      members: [{ userId: outsider.user.id, access: 'owner' }],
    });
    expect(invalidAccess.status).toBe(400);
    expect(await prisma!.group.findUnique({ where: { id: 'invalid-member-access' } })).toBeNull();
  });

  it('creates invites without granting membership until acceptance and supports declining', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');
    const invitee = await createAuthorizedAccount('invite-accept');
    const decliningInvitee = await createAuthorizedAccount('invite-decline');

    const invited = await request('/groups/shared-group/add_member', owner.accessToken, 'PATCH', {
      userId: invitee.user.id,
      access: 'edit',
    });
    expect(invited.status).toBe(200);
    expect(
      await prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: 'shared-group', userId: invitee.user.id } },
      })
    ).toBeNull();

    const pending = await request('/groups/invites', invitee.accessToken);
    expect(pending.status).toBe(200);
    const pendingInvite = ((await pending.json()) as { id: string; groupId: string; status: string }[]).find(
      (invite) => invite.groupId === 'shared-group'
    );
    expect(pendingInvite).toMatchObject({ groupId: 'shared-group', status: 'pending' });
    expect((await request(`/groups/invites/${pendingInvite!.id}/accept`, outsider.accessToken, 'POST')).status).toBe(
      404
    );

    expect((await request(`/groups/invites/${pendingInvite!.id}/accept`, invitee.accessToken, 'POST')).status).toBe(
      200
    );
    expect(
      await prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: 'shared-group', userId: invitee.user.id } },
      })
    ).toMatchObject({ access: 'edit' });
    expect((await request(`/groups/invites/${pendingInvite!.id}/accept`, invitee.accessToken, 'POST')).status).toBe(
      404
    );

    const declining = await request('/groups/shared-group/add_member', groupAdmin.accessToken, 'PATCH', {
      userId: decliningInvitee.user.id,
      access: 'read',
    });
    expect(declining.status).toBe(200);
    const declineList = await request('/groups/invites', decliningInvitee.accessToken);
    const declineInvite = ((await declineList.json()) as { id: string; groupId: string }[]).find(
      (invite) => invite.groupId === 'shared-group'
    );
    expect(declineInvite).toBeDefined();
    expect(
      (await request(`/groups/invites/${declineInvite!.id}/decline`, decliningInvitee.accessToken, 'POST')).status
    ).toBe(200);
    expect(
      await prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: 'shared-group', userId: decliningInvitee.user.id } },
      })
    ).toBeNull();
    expect(await request('/groups/invites', decliningInvitee.accessToken).then((response) => response.json())).toEqual(
      []
    );
  });

  it('does not allow other members or pending invites in personal groups', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');
    const personal = await prisma.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });

    const added = await request(`/groups/${personal.id}/add_member`, owner.accessToken, 'PATCH', {
      userId: outsider.user.id,
      access: 'read',
    });
    expect(added.status).toBe(403);
    expect(
      await prisma.groupInvite.findUnique({
        where: { groupId_inviteeId: { groupId: personal.id, inviteeId: outsider.user.id } },
      })
    ).toBeNull();

    const created = await request('/groups', owner.accessToken, 'POST', {
      id: 'personal-with-member',
      name: 'Not personal',
      personal: true,
      members: [{ userId: outsider.user.id, access: 'read' }],
    });
    expect(created.status).toBe(400);
    expect(await prisma.group.findUnique({ where: { id: 'personal-with-member' } })).toBeNull();

    const converted = await request('/groups/shared-group', owner.accessToken, 'PATCH', { personal: true });
    expect(converted.status).toBe(400);
  });

  it('allows members to leave and transfers ownership to an existing member', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');
    const leavingMember = await createAuthorizedAccount('leaving-member');
    await request('/groups/shared-group/add_member', owner.accessToken, 'PATCH', {
      userId: leavingMember.user.id,
      access: 'read',
    });
    await acceptGroupInvite(leavingMember, 'shared-group');

    const left = await request('/groups/shared-group/leave', leavingMember.accessToken, 'POST');
    expect(left.status).toBe(200);
    expect((await request('/groups/shared-group', leavingMember.accessToken)).status).toBe(401);
    expect((await request('/groups/shared-group/leave', owner.accessToken, 'POST')).status).toBe(403);

    const nextOwner = await createAuthorizedAccount('next-owner');
    const created = await request('/groups', owner.accessToken, 'POST', {
      id: 'transfer-ownership-group',
      name: 'Transfer ownership',
    });
    expect(created.status).toBe(201);
    expect(
      (
        await request('/groups/transfer-ownership-group/add_member', owner.accessToken, 'PATCH', {
          userId: nextOwner.user.id,
          access: 'admin',
        })
      ).status
    ).toBe(200);
    await acceptGroupInvite(nextOwner, 'transfer-ownership-group');

    const transferred = await request(
      '/groups/transfer-ownership-group/transfer_ownership',
      owner.accessToken,
      'POST',
      { userId: nextOwner.user.id }
    );
    expect(transferred.status).toBe(200);
    expect(await prisma.group.findUniqueOrThrow({ where: { id: 'transfer-ownership-group' } })).toMatchObject({
      ownerId: nextOwner.user.id,
    });
    expect(
      await prisma.groupMember.findUniqueOrThrow({
        where: { groupId_userId: { groupId: 'transfer-ownership-group', userId: owner.user.id } },
      })
    ).toMatchObject({ access: 'admin' });
    expect((await request('/groups/transfer-ownership-group/leave', owner.accessToken, 'POST')).status).toBe(200);
    expect((await request('/groups/transfer-ownership-group/leave', nextOwner.accessToken, 'POST')).status).toBe(403);
  });

  it('allows server owners and admins to list all groups', async () => {
    expect((await request('/groups/all', serverOwner.accessToken)).status).toBe(200);
    expect((await request('/groups/all', serverAdmin.accessToken)).status).toBe(200);
    expect((await request('/groups/all', owner.accessToken)).status).toBe(403);
  });

  it('applies read, edit, admin, and owner levels to files', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
    const groupId = 'shared-group';
    const sourceUri = 'permission-source.txt';
    await writeFile(join(tempDir, 'files', groupId, sourceUri), 'readable data');

    const list = await request('/files/all', reader.accessToken, 'POST', { items: [{ groupId, path: '' }] });
    expect(list.status).toBe(201);
    const search = await request('/files/search?query=permission-source.txt', reader.accessToken);
    expect(search.status).toBe(200);
    expect(await search.json()).toContainEqual(expect.objectContaining({ groupId, uri: sourceUri }));
    const query = new URLSearchParams({ groupId, fileUri: sourceUri });
    expect((await request(`/files/info?${query}`, reader.accessToken)).status).toBe(200);
    const download = await request(`/files/download?${query}`, reader.accessToken);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('readable data');
    expect((await request(`/files?${query}`, reader.accessToken)).status).toBe(200);

    const expectForbidden = async (response: Response) => {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ message: 'api.groups.accessDenied' });
    };
    const forbiddenWrites = [
      request('/files/folder', reader.accessToken, 'POST', {
        groupId,
        newPath: '',
        name: 'reader-folder',
      }),
      uploadFile(reader.accessToken, { groupId, newPath: '', name: 'reader-upload' }, 'reader.txt', 'reader data'),
      request('/files/upload-check', reader.accessToken, 'POST', {
        groupId,
        newPath: '',
        name: 'reader-check.txt',
      }),
      request('/files', reader.accessToken, 'PATCH', {
        groupId,
        fileUri: sourceUri,
        newPath: 'reader-target',
        name: 'moved.txt',
      }),
      request('/files', reader.accessToken, 'PATCH', {
        groupId,
        fileUri: sourceUri,
        newPath: '',
        name: 'renamed.txt',
      }),
      request('/files/copy', reader.accessToken, 'POST', {
        groupId,
        fileUri: sourceUri,
        newPath: '',
        name: 'copied.txt',
      }),
      request('/files', reader.accessToken, 'DELETE', { groupId, fileUri: sourceUri }),
      request('/files/folder', outsider.accessToken, 'POST', {
        groupId,
        newPath: '',
        name: 'outsider-folder',
      }),
    ];
    for (const response of forbiddenWrites) {
      await expectForbidden(await response);
    }

    expect(
      (
        await request('/files/folder', editor.accessToken, 'POST', {
          groupId,
          newPath: '',
          name: 'editor-folder',
        })
      ).status
    ).toBe(201);
    const upload = await uploadFile(
      editor.accessToken,
      { groupId, newPath: 'editor-folder', name: 'source.txt', conflict: 'rename' },
      'source.txt',
      'editor data'
    );
    expect(upload.status).toBe(201);
    expect((await upload.json()) as { filePath: string }).toMatchObject({
      filePath: 'editor-folder/source.txt',
    });
    expect(
      (
        await request('/files', editor.accessToken, 'PATCH', {
          groupId,
          fileUri: 'editor-folder/source.txt',
          newPath: 'editor-folder',
          name: 'moved.txt',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request('/files', editor.accessToken, 'PATCH', {
          groupId,
          fileUri: 'editor-folder/moved.txt',
          newPath: 'editor-folder',
          name: 'renamed.txt',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request('/files/copy', editor.accessToken, 'POST', {
          groupId,
          fileUri: 'editor-folder/renamed.txt',
          newPath: 'editor-folder',
          name: 'copied.txt',
        })
      ).status
    ).toBe(201);
    expect(
      (
        await request('/files', editor.accessToken, 'DELETE', {
          groupId,
          fileUri: 'editor-folder/copied.txt',
        })
      ).status
    ).toBe(200);

    expect(
      (
        await request('/files/folder', groupAdmin.accessToken, 'POST', {
          groupId,
          newPath: '',
          name: 'admin-folder',
        })
      ).status
    ).toBe(201);
    expect(
      (
        await request('/files', groupAdmin.accessToken, 'DELETE', {
          groupId,
          fileUri: 'admin-folder',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request('/files/folder', owner.accessToken, 'POST', {
          groupId,
          newPath: '',
          name: 'owner-folder',
        })
      ).status
    ).toBe(201);
    expect(
      (
        await request('/files', owner.accessToken, 'DELETE', {
          groupId,
          fileUri: 'owner-folder',
        })
      ).status
    ).toBe(200);
  });

  it('streams file previews with MIME types and byte ranges', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
    const groupId = 'shared-group';
    const fileUri = 'viewer-sample.txt';
    await writeFile(join(tempDir, 'files', groupId, fileUri), '0123456789');

    const query = new URLSearchParams({ groupId, fileUri });
    const info = await request(`/files/info?${query}`, reader.accessToken);
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ mimeType: 'text/plain', name: fileUri, size: 10 });

    const full = await request(`/files/download?${query}`, reader.accessToken);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toContain('text/plain');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe('10');
    expect(full.headers.get('content-disposition')).toContain('viewer-sample.txt');
    expect(full.headers.get('cache-control')).toBe('private, max-age=300');

    const viewerTokenResponse = await request('/files/viewer-token', reader.accessToken, 'POST', {
      groupId,
      fileUri,
    });
    expect(viewerTokenResponse.status).toBe(201);
    const { token } = (await viewerTokenResponse.json()) as { token: string };

    const viewerQuery = new URLSearchParams({ groupId, fileUri, viewerToken: token });
    const partial = await request(`/files/download?${viewerQuery}`, undefined, 'GET', undefined, {
      Range: 'bytes=3-6',
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 3-6/10');
    expect(partial.headers.get('content-length')).toBe('4');
    expect(await partial.text()).toBe('3456');

    const unsatisfiable = await request(`/files/download?${viewerQuery}`, undefined, 'GET', undefined, {
      Range: 'bytes=99-',
    });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10');

    const wrongFile = new URLSearchParams({ groupId, fileUri: 'other.txt', viewerToken: token });
    expect((await request(`/files/download?${wrongFile}`)).status).toBe(401);

    await writeFile(join(tempDir, 'storage', groupId, 'linked-media.jpg'), 'media content');
    const mediaTokenResponse = await request(
      `/gallery/photo/${linkedMediaId}/viewer-token`,
      owner.accessToken,
      'POST'
    );
    expect(mediaTokenResponse.status).toBe(201);
    const { token: mediaToken } = (await mediaTokenResponse.json()) as { token: string };
    const media = await request(`/gallery/photo/${linkedMediaId}/file?viewerToken=${mediaToken}`);
    expect(media.status).toBe(200);
    expect(await media.text()).toBe('media content');
    await rm(join(tempDir, 'storage', groupId, 'linked-media.jpg'), { force: true });
  });

  it('lets only the owner control availability while preserving owner recovery access', async () => {
    if (!prisma || !authService || !tempDir) throw new Error('Test services were not initialized');
    const groupId = 'shared-group';
    const fileUri = 'availability-sample.txt';
    await writeFile(join(tempDir, 'files', groupId, fileUri), 'available content');

    const viewerTokenResponse = await request('/files/viewer-token', reader.accessToken, 'POST', {
      groupId,
      fileUri,
    });
    expect(viewerTokenResponse.status).toBe(201);
    const { token: viewerToken } = (await viewerTokenResponse.json()) as { token: string };
    const viewerQuery = new URLSearchParams({ groupId, fileUri, viewerToken });

    const initial = await request('/server/state');
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ disabled: false, serverName: 'Test SpaceSilo' });

    const countsBefore = {
      users: await prisma.user.count(),
      sessions: await prisma.session.count(),
      groups: await prisma.group.count(),
    };
    const settingsBefore = await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });

    for (const account of [serverAdmin, reader]) {
      const denied = await request('/server/state', account.accessToken, 'PATCH', { disabled: true });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ message: 'api.common.forbidden' });
    }

    const disabling = await request('/server/state', serverOwner.accessToken, 'PATCH', { disabled: true });
    expect(disabling.status).toBe(200);
    expect(await disabling.json()).toEqual({ disabled: true, serverName: 'Test SpaceSilo' });

    try {
      const publicState = await request('/server/state');
      expect(publicState.status).toBe(200);
      const stateBody = (await publicState.json()) as Record<string, unknown>;
      expect(stateBody).toEqual({ disabled: true, serverName: 'Test SpaceSilo' });
      expect(Object.keys(stateBody)).toEqual(['disabled', 'serverName']);

      for (const account of [serverAdmin, reader]) {
        const blocked = await request('/users/me', account.accessToken);
        expect(blocked.status).toBe(503);
        expect(await blocked.json()).toMatchObject({ message: 'api.server.disabled' });
        const blockedSessions = await request('/auth/sessions', account.accessToken);
        expect(blockedSessions.status).toBe(503);
        expect(await blockedSessions.json()).toMatchObject({ message: 'api.server.disabled' });
      }
      expect((await request('/users/me', serverOwner.accessToken)).status).toBe(200);
      expect((await request('/auth/sessions', serverOwner.accessToken)).status).toBe(200);

      for (const account of [serverAdmin, reader]) {
        const denied = await request('/server/state', account.accessToken, 'PATCH', { disabled: false });
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ message: 'api.common.forbidden' });
      }

      expect(await prisma.user.count()).toBe(countsBefore.users);
      expect(await prisma.session.count()).toBe(countsBefore.sessions);
      expect(await prisma.group.count()).toBe(countsBefore.groups);
      expect((await prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).maxUploadSize).toBe(
        settingsBefore.maxUploadSize
      );
      expect(await readFile(join(tempDir, 'files', groupId, fileUri), 'utf8')).toBe('available content');

      for (const account of [serverAdmin, reader]) {
        await expect(
          authService.login({ email: account.user.email, password: 'test-password' })
        ).rejects.toMatchObject({ status: 503, response: { message: 'api.server.disabled' } });
        await expect(authService.refresh({ refreshToken: account.refreshToken })).rejects.toMatchObject({
          status: 503,
          response: { message: 'api.server.disabled' },
        });
      }

      await expect(
        authService.login({ email: serverOwner.user.email, password: 'test-password' })
      ).resolves.toMatchObject({ user: { id: serverOwner.user.id, role: 'owner' } });
      await expect(authService.refresh({ refreshToken: serverOwner.refreshToken })).resolves.toMatchObject({
        user: { id: serverOwner.user.id, role: 'owner' },
      });

      const viewer = await request(`/files/download?${viewerQuery}`);
      expect(viewer.status).toBe(503);
      expect(await viewer.json()).toMatchObject({ message: 'api.server.disabled' });
    } finally {
      const restored = await request('/server/state', serverOwner.accessToken, 'PATCH', { disabled: false });
      expect(restored.status).toBe(200);
      expect(await restored.json()).toEqual({ disabled: false, serverName: 'Test SpaceSilo' });
    }

    for (const account of [serverAdmin, reader]) {
      await expect(authService.refresh({ refreshToken: account.refreshToken })).resolves.toMatchObject({
        user: { id: account.user.id, role: account.user.role },
      });
    }
    const viewer = await request(`/files/download?${viewerQuery}`);
    expect(viewer.status).toBe(200);
    expect(await viewer.text()).toBe('available content');
    await rm(join(tempDir, 'files', groupId, fileUri), { force: true });
  });

  it('lets editors create notes but rejects readers and outsiders', async () => {
    const body = { groupId: 'shared-group', content: 'Editor note' };
    expect((await request('/notes', editor.accessToken, 'POST', body)).status).toBe(201);
    expect((await request('/notes', reader.accessToken, 'POST', body)).status).toBe(403);
    expect((await request('/notes', outsider.accessToken, 'POST', body)).status).toBe(403);
  });

  it('applies read, edit, admin, and owner levels to notes', async () => {
    expect((await request(`/notes/${noteId}`, reader.accessToken)).status).toBe(200);

    const editorNote = await request('/notes', editor.accessToken, 'POST', {
      groupId: 'shared-group',
      content: 'Editor matrix note',
    });
    expect(editorNote.status).toBe(201);
    const editorNoteBody = (await editorNote.json()) as { id: string; updatedAt: string };
    expect(
      (
        await request(`/notes/${editorNoteBody.id}`, editor.accessToken, 'PATCH', {
          content: 'Updated',
          updatedAt: editorNoteBody.updatedAt,
        })
      ).status
    ).toBe(200);
    const editorNoteId = editorNoteBody.id;
    expect((await request(`/notes/${editorNoteId}`, editor.accessToken, 'DELETE')).status).toBe(403);
    expect((await request(`/notes/${editorNoteId}`, groupAdmin.accessToken, 'DELETE')).status).toBe(200);

    const adminNote = await request('/notes', groupAdmin.accessToken, 'POST', {
      groupId: 'shared-group',
      content: 'Admin matrix note',
    });
    expect(adminNote.status).toBe(201);

    const ownerNote = await request('/notes', owner.accessToken, 'POST', {
      groupId: 'shared-group',
      content: 'Owner matrix note',
    });
    expect(ownerNote.status).toBe(201);
  });

  it('stores note pins and colors and rejects stale writes', async () => {
    const created = await request('/notes', editor.accessToken, 'POST', {
      groupId: 'shared-group',
      content: 'Pinned checklist',
      color: '#123456',
      pinned: true,
    });
    expect(created.status).toBe(201);
    const note = (await created.json()) as {
      id: string;
      color: string | null;
      pinned: boolean;
      updatedAt: string;
    };
    expect(note).toMatchObject({ color: '#123456', pinned: true });

    const updated = await request(`/notes/${note.id}`, editor.accessToken, 'PATCH', {
      content: 'Updated checklist',
      color: null,
      updatedAt: note.updatedAt,
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ color: null, pinned: true, content: 'Updated checklist' });

    const stale = await request(`/notes/${note.id}`, editor.accessToken, 'PATCH', {
      content: 'Stale checklist',
      updatedAt: note.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ statusCode: 409, message: 'api.notes.staleUpdate' });

    const notes = await request('/notes', editor.accessToken);
    expect(notes.status).toBe(200);
    expect(((await notes.json()) as Array<{ id: string }>)[0]?.id).toBe(note.id);

    expect(
      (
        await request('/notes', editor.accessToken, 'POST', {
          groupId: 'shared-group',
          content: 'Invalid color',
          color: 'not-a-color',
        })
      ).status
    ).toBe(400);
  });

  it('uses group access for linked albums and media', async () => {
    expect((await request(`/gallery/album/${linkedAlbumId}`, reader.accessToken)).status).toBe(200);
    expect((await request(`/gallery/photo/${linkedMediaId}`, reader.accessToken)).status).toBe(200);
    expect((await request(`/gallery/photo/${linkedMediaId}`, outsider.accessToken)).status).toBe(401);

    expect(
      (
        await request(`/gallery/album/${linkedAlbumId}`, reader.accessToken, 'PATCH', {
          name: 'Reader change',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(`/gallery/album/${linkedAlbumId}`, editor.accessToken, 'PATCH', {
          name: 'Editor change',
        })
      ).status
    ).toBe(200);

    expect(
      (
        await request('/gallery/photo/trash', reader.accessToken, 'PATCH', {
          photoIds: [linkedMediaId],
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request('/gallery/photo/trash', editor.accessToken, 'PATCH', {
          photoIds: [linkedMediaId],
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request('/gallery/photo/restore', groupAdmin.accessToken, 'PATCH', {
          photoIds: [linkedMediaId],
        })
      ).status
    ).toBe(200);
  });

  it('supports album trash actions, recursive deletion, and restore fallback', async () => {
    const moveParent = await prisma!.album.create({
      data: {
        name: 'SPA-30 move parent',
        capturedAt: new Date('2024-01-01T00:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const moveTarget = await prisma!.album.create({
      data: {
        name: 'SPA-30 move target',
        capturedAt: new Date('2024-06-15T00:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: moveParent.id,
      },
    });
    const moveChild = await prisma!.album.create({
      data: {
        name: 'SPA-30 move child',
        capturedAt: new Date('2024-05-15T00:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: moveTarget.id,
      },
    });
    const recursiveGrandparent = await prisma!.album.create({
      data: {
        name: 'SPA-30 recursive grandparent',
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const recursiveRoot = await prisma!.album.create({
      data: {
        name: 'SPA-30 recursive root',
        capturedAt: new Date('2024-04-30T00:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: recursiveGrandparent.id,
      },
    });
    const recursiveDescendant = await prisma!.album.create({
      data: {
        name: 'SPA-30 recursive descendant',
        capturedAt: new Date('2024-04-15T00:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: recursiveRoot.id,
      },
    });

    const [moveTargetMedia, moveChildMedia, recursiveRootMedia, recursiveDescendantMedia] = await Promise.all([
      prisma!.media.create({
        data: {
          url: '',
          path: 'shared-group/spa30-move-target.jpg',
          hash: 'spa30-move-target-hash',
          stemKey: 'spa30-move-target',
          capturedAt: new Date('2024-06-15T00:00:00.000Z'),
          ownerId: owner.user.id,
          groupId: 'shared-group',
        },
      }),
      prisma!.media.create({
        data: {
          url: '',
          path: 'shared-group/spa30-move-child.jpg',
          hash: 'spa30-move-child-hash',
          stemKey: 'spa30-move-child',
          capturedAt: new Date('2024-05-15T00:00:00.000Z'),
          ownerId: owner.user.id,
          groupId: 'shared-group',
        },
      }),
      prisma!.media.create({
        data: {
          url: '',
          path: 'shared-group/spa30-recursive-root.jpg',
          hash: 'spa30-recursive-root-hash',
          stemKey: 'spa30-recursive-root',
          capturedAt: new Date('2024-04-30T00:00:00.000Z'),
          ownerId: owner.user.id,
          groupId: 'shared-group',
        },
      }),
      prisma!.media.create({
        data: {
          url: '',
          path: 'shared-group/spa30-recursive-descendant.jpg',
          hash: 'spa30-recursive-descendant-hash',
          stemKey: 'spa30-recursive-descendant',
          capturedAt: new Date('2024-04-15T00:00:00.000Z'),
          ownerId: owner.user.id,
          groupId: 'shared-group',
        },
      }),
    ]);

    await Promise.all([
      prisma!.album.update({
        where: { id: moveTarget.id },
        data: { media: { connect: { id: moveTargetMedia.id } } },
      }),
      prisma!.album.update({
        where: { id: moveChild.id },
        data: { media: { connect: { id: moveChildMedia.id } } },
      }),
      prisma!.album.update({
        where: { id: recursiveRoot.id },
        data: { media: { connect: { id: recursiveRootMedia.id } } },
      }),
      prisma!.album.update({
        where: { id: recursiveDescendant.id },
        data: { media: { connect: { id: recursiveDescendantMedia.id } } },
      }),
    ]);

    const albumIds = [
      moveParent.id,
      moveTarget.id,
      moveChild.id,
      recursiveGrandparent.id,
      recursiveRoot.id,
      recursiveDescendant.id,
    ];
    const mediaIds = [
      moveTargetMedia.id,
      moveChildMedia.id,
      recursiveRootMedia.id,
      recursiveDescendantMedia.id,
    ];

    try {
      expect(
        (
          await request(`/gallery/album/${moveTarget.id}`, reader.accessToken, 'DELETE', {
            childAction: 'move-to-parent',
          })
        ).status
      ).toBe(403);
      expect(
        (
          await request(`/gallery/album/${moveTarget.id}`, editor.accessToken, 'DELETE', {
            childAction: 'move-to-parent',
          })
        ).status
      ).toBe(200);

      const trashedMoveTarget = await prisma!.album.findUniqueOrThrow({
        where: { id: moveTarget.id },
        include: { media: { select: { id: true } }, subalbums: { select: { id: true } } },
      });
      expect(trashedMoveTarget.deletedAt).toBeInstanceOf(Date);
      expect(trashedMoveTarget.media).toEqual([]);
      expect(trashedMoveTarget.subalbums).toEqual([]);

      const activeMoveChild = await prisma!.album.findUniqueOrThrow({ where: { id: moveChild.id } });
      expect(activeMoveChild.deletedAt).toBeNull();
      expect(activeMoveChild.parentId).toBe(moveParent.id);

      expect(
        (await prisma!.media.findUniqueOrThrow({ where: { id: moveTargetMedia.id } })).deletedAt
      ).toBeNull();
      expect(
        (await prisma!.media.findUniqueOrThrow({ where: { id: moveChildMedia.id } })).deletedAt
      ).toBeNull();

      const recomputedMoveParent = await prisma!.album.findUniqueOrThrow({ where: { id: moveParent.id } });
      expect(recomputedMoveParent.capturedAt).toEqual(new Date('2024-05-15T00:00:00.000Z'));

      expect(
        (
          await request(`/gallery/album/${recursiveRoot.id}`, editor.accessToken, 'DELETE', {
            childAction: 'delete-recursively',
          })
        ).status
      ).toBe(200);

      const trashedRecursiveRoot = await prisma!.album.findUniqueOrThrow({
        where: { id: recursiveRoot.id },
        include: { media: { select: { id: true } } },
      });
      const trashedRecursiveDescendant = await prisma!.album.findUniqueOrThrow({
        where: { id: recursiveDescendant.id },
        include: { media: { select: { id: true } } },
      });
      expect(trashedRecursiveRoot.deletedAt).toBeInstanceOf(Date);
      expect(trashedRecursiveDescendant.deletedAt).toBeInstanceOf(Date);
      expect(trashedRecursiveRoot.media).toEqual([]);
      expect(trashedRecursiveDescendant.media).toEqual([]);
      expect(
        (await prisma!.media.findUniqueOrThrow({ where: { id: recursiveRootMedia.id } })).deletedAt
      ).toBeNull();
      expect(
        (await prisma!.media.findUniqueOrThrow({ where: { id: recursiveDescendantMedia.id } })).deletedAt
      ).toBeNull();

      const trashResponse = await request('/gallery/album?trash=true', reader.accessToken);
      expect(trashResponse.status).toBe(200);
      const trashIds = ((await trashResponse.json()) as { id: string }[]).map((album) => album.id);
      expect(trashIds).toEqual(
        expect.arrayContaining([moveTarget.id, recursiveRoot.id, recursiveDescendant.id])
      );
      expect(trashIds).not.toContain(moveParent.id);
      expect(trashIds).not.toContain(moveChild.id);
      expect(trashIds).not.toContain(recursiveGrandparent.id);

      const activeResponse = await request('/gallery/album', reader.accessToken);
      expect(activeResponse.status).toBe(200);
      const activeIds = ((await activeResponse.json()) as { id: string }[]).map((album) => album.id);
      expect(activeIds).not.toContain(moveTarget.id);
      expect(activeIds).not.toContain(recursiveRoot.id);
      expect(activeIds).not.toContain(recursiveDescendant.id);
      expect(activeIds).toContain(moveChild.id);

      expect(
        (
          await request(`/gallery/album/${moveTarget.id}/restore`, editor.accessToken, 'PATCH')
        ).status
      ).toBe(200);
      const restoredMoveTarget = await prisma!.album.findUniqueOrThrow({ where: { id: moveTarget.id } });
      expect(restoredMoveTarget.deletedAt).toBeNull();
      expect(restoredMoveTarget.parentId).toBe(moveParent.id);

      expect(
        (
          await request(`/gallery/album/${recursiveDescendant.id}/restore`, editor.accessToken, 'PATCH')
        ).status
      ).toBe(200);
      const restoredRecursiveDescendant = await prisma!.album.findUniqueOrThrow({
        where: { id: recursiveDescendant.id },
      });
      expect(restoredRecursiveDescendant.deletedAt).toBeNull();
      expect(restoredRecursiveDescendant.parentId).toBe(recursiveGrandparent.id);

      expect(
        (
          await request(`/gallery/album/${recursiveRoot.id}/restore`, editor.accessToken, 'PATCH')
        ).status
      ).toBe(200);
      const restoredRecursiveRoot = await prisma!.album.findUniqueOrThrow({ where: { id: recursiveRoot.id } });
      expect(restoredRecursiveRoot.deletedAt).toBeNull();
      expect(restoredRecursiveRoot.parentId).toBe(recursiveGrandparent.id);

      const finalTrashResponse = await request('/gallery/album?trash=true', reader.accessToken);
      expect(finalTrashResponse.status).toBe(200);
      const finalTrashIds = ((await finalTrashResponse.json()) as { id: string }[]).map((album) => album.id);
      expect(finalTrashIds).not.toContain(moveTarget.id);
      expect(finalTrashIds).not.toContain(recursiveRoot.id);
      expect(finalTrashIds).not.toContain(recursiveDescendant.id);

      const finalActiveResponse = await request('/gallery/album', reader.accessToken);
      expect(finalActiveResponse.status).toBe(200);
      const finalActiveIds = ((await finalActiveResponse.json()) as { id: string }[]).map((album) => album.id);
      expect(finalActiveIds).toContain(moveTarget.id);
      expect(finalActiveIds).toContain(recursiveRoot.id);
      expect(finalActiveIds).toContain(recursiveDescendant.id);
    } finally {
      await prisma!.album.updateMany({
        where: { id: { in: albumIds } },
        data: { parentId: null },
      });
      await prisma!.album.deleteMany({ where: { id: { in: albumIds } } });
      await prisma!.media.deleteMany({ where: { id: { in: mediaIds } } });
    }
  });

  it('stores gallery uploads in the selected group reserved date path', async () => {
    const denied = await uploadGalleryFile(reader.accessToken, 'reader.jpg', 'reader data', {
      groupId: 'shared-group',
      capturedAt: '2024-05-06T12:00:00.000Z',
    });
    expect(denied.status).toBe(403);

    const uploaded = await uploadGalleryFile(editor.accessToken, 'holiday.cr2', 'group upload data', {
      groupId: 'shared-group',
      capturedAt: '2024-05-06T12:00:00.000Z',
    });
    expect(uploaded.status).toBe(201);
    const result = (await uploaded.json()) as { id: string; groupId: string };
    const sidecar = await uploadGalleryFile(editor.accessToken, 'holiday.cr2.xmp', 'group sidecar data', {
      groupId: 'shared-group',
    });
    expect(sidecar.status).toBe(201);
    expect(((await sidecar.json()) as { id: string }).id).toBe(result.id);

    const media = await prisma!.media.findUniqueOrThrow({ where: { id: result.id }, include: { files: true } });
    expect(result.groupId).toBe('shared-group');
    expect(media.groupId).toBe('shared-group');
    expect(media.path).toBe('shared-group/_media/2024/05/holiday.cr2');
    expect(media.files.map((file) => file.path)).toEqual([
      'shared-group/_media/2024/05/holiday.cr2',
      'shared-group/_media/2024/05/holiday.cr2.xmp',
    ]);
    expect(
      await readFile(join(tempDir!, 'storage', 'shared-group', '_media', '2024', '05', 'holiday.cr2'), 'utf8')
    ).toBe('group upload data');

    const derivativeImage = await sharp({
      create: { width: 1921, height: 1081, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .jpeg()
      .toBuffer();
    const derivativeUpload = await uploadGalleryFile(editor.accessToken, 'derivative-layout.jpg', derivativeImage, {
      groupId: 'shared-group',
      capturedAt: '2024-05-07T12:00:00.000Z',
    });
    expect(derivativeUpload.status).toBe(201);
    const derivativeMedia = await prisma!.media.findUniqueOrThrow({
      where: { id: ((await derivativeUpload.json()) as { id: string }).id },
      select: { hash: true, thumbnailPath: true },
    });
    const derivativeName = `${derivativeMedia.hash.slice(0, 16)}.jpg`;
    expect(derivativeMedia.thumbnailPath).toBe(`thumbnails/shared-group/2024/05/${derivativeName}`);
    expect(
      (await lstat(join(tempDir!, 'appdata', 'thumbnails', 'shared-group', '2024', '05', derivativeName))).isFile()
    ).toBe(true);
    expect(
      (await lstat(join(tempDir!, 'appdata', 'previews', 'shared-group', '2024', '05', derivativeName))).isFile()
    ).toBe(true);

    const info = await request(`/gallery/photo/${result.id}/info`, reader.accessToken);
    expect(info.status).toBe(200);
    const infoBody = (await info.json()) as { groupId: string; groupName: string; files: { path: string }[] };
    expect(infoBody).toMatchObject({ groupId: 'shared-group', groupName: 'Shared' });
    expect(infoBody.files[0]?.path).toBe(media.path);
    expect(infoBody.files[0]?.path).not.toContain(tempDir!);
  });

  it('defaults uploads to the personal group and scopes exact deduplication by group', async () => {
    const personalGroup = await prisma!.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });
    const content = 'same content in two groups';
    const shared = await uploadGalleryFile(owner.accessToken, 'shared-copy.bin', content, {
      groupId: 'shared-group',
      capturedAt: '2024-06-01T00:00:00.000Z',
    });
    const personal = await uploadGalleryFile(owner.accessToken, 'personal-copy.bin', content, {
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
      await prisma!.mediaFile.count({
        where: { hash: createHash('sha256').update(content).digest('hex') },
      })
    ).toBe(2);
  });

  it('keeps albums and their media in one group', async () => {
    const personalPhoto = await prisma!.media.findFirstOrThrow({
      where: { ownerId: owner.user.id, group: { personal: true } },
      select: { id: true },
    });

    const denied = await request('/gallery/album', reader.accessToken, 'POST', {
      name: 'Reader album',
      groupId: 'shared-group',
    });
    expect(denied.status).toBe(403);

    const created = await request('/gallery/album', editor.accessToken, 'POST', {
      name: 'Editor album',
      groupId: 'shared-group',
      photoIds: [linkedMediaId],
    });
    expect(created.status).toBe(201);
    const album = (await created.json()) as { groupId: string; groupName: string };
    expect(album).toMatchObject({ groupId: 'shared-group', groupName: 'Shared' });

    const mismatched = await request('/gallery/album', owner.accessToken, 'POST', {
      name: 'Mixed album',
      groupId: 'shared-group',
      photoIds: [personalPhoto.id],
    });
    expect(mismatched.status).toBe(400);
  });

  it('supports same-group album parent moves and rejects unsafe moves', async () => {
    const crossGroup = await prisma!.group.create({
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
    const firstParent = await prisma!.album.create({
      data: {
        name: 'SPA-91 first parent',
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const secondParent = await prisma!.album.create({
      data: {
        name: 'SPA-91 second parent',
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const targetAlbum = await prisma!.album.create({
      data: {
        name: 'SPA-91 target',
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const descendant = await prisma!.album.create({
      data: {
        name: 'SPA-91 descendant',
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: targetAlbum.id,
      },
    });
    const crossGroupParent = await prisma!.album.create({
      data: {
        name: 'SPA-91 cross parent',
        ownerId: owner.user.id,
        groupId: crossGroup.id,
      },
    });
    const preservedMedia = await prisma!.media.create({
      data: {
        url: '',
        path: 'shared-group/spa91-preserved.jpg',
        hash: 'spa91-preserved-hash',
        stemKey: 'spa91-preserved',
        capturedAt: new Date('2025-01-15T12:00:00.000Z'),
        ownerId: owner.user.id,
        groupId: 'shared-group',
        albums: { connect: { id: targetAlbum.id } },
      },
    });
    const albumIds = [firstParent.id, secondParent.id, targetAlbum.id, descendant.id, crossGroupParent.id];

    try {
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, reader.accessToken, 'PATCH', {
            parentId: firstParent.id,
          })
        ).status
      ).toBe(403);

      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: firstParent.id,
          })
        ).status
      ).toBe(200);
      expect((await prisma!.album.findUniqueOrThrow({ where: { id: targetAlbum.id } })).parentId).toBe(firstParent.id);

      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: firstParent.id,
          })
        ).status
      ).toBe(200);
      expect((await prisma!.album.findUniqueOrThrow({ where: { id: targetAlbum.id } })).parentId).toBe(firstParent.id);

      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: targetAlbum.id,
          })
        ).status
      ).toBe(400);
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: descendant.id,
          })
        ).status
      ).toBe(400);
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: crossGroupParent.id,
          })
        ).status
      ).toBe(400);

      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'PATCH', {
            parentId: secondParent.id,
          })
        ).status
      ).toBe(200);
      expect((await prisma!.album.findUniqueOrThrow({ where: { id: targetAlbum.id } })).parentId).toBe(secondParent.id);

      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}`, editor.accessToken, 'DELETE', {
            childAction: 'move-to-parent',
          })
        ).status
      ).toBe(200);

      const trashedTarget = await prisma!.album.findUniqueOrThrow({
        where: { id: targetAlbum.id },
        include: { media: { select: { id: true } } },
      });
      const movedDescendant = await prisma!.album.findUniqueOrThrow({
        where: { id: descendant.id },
      });
      const originalMedia = await prisma!.media.findUniqueOrThrow({
        where: { id: preservedMedia.id },
      });
      expect(trashedTarget.deletedAt).toBeInstanceOf(Date);
      expect(trashedTarget.media).toEqual([]);
      expect(movedDescendant.deletedAt).toBeNull();
      expect(movedDescendant.parentId).toBe(secondParent.id);
      expect(originalMedia.deletedAt).toBeNull();
    } finally {
      await prisma!.album.updateMany({
        where: { id: { in: albumIds } },
        data: { parentId: null },
      });
      await prisma!.album.deleteMany({ where: { id: { in: albumIds } } });
      await prisma!.media.deleteMany({ where: { id: preservedMedia.id } });
      await prisma!.group.delete({ where: { id: crossGroup.id } });
    }
  });

  it('permanently removes only trashed albums in admin-accessible groups', async () => {
    const group = await prisma!.group.create({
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
    const activeAlbum = await prisma!.album.create({
      data: {
        name: 'SPA-91 active album',
        ownerId: owner.user.id,
        groupId: group.id,
      },
    });
    const trashedParent = await prisma!.album.create({
      data: {
        name: 'SPA-91 trashed parent',
        ownerId: owner.user.id,
        groupId: group.id,
        deletedAt: new Date('2025-01-02T00:00:00.000Z'),
      },
    });
    const trashedChild = await prisma!.album.create({
      data: {
        name: 'SPA-91 trashed child',
        ownerId: owner.user.id,
        groupId: group.id,
        parentId: trashedParent.id,
        deletedAt: new Date('2025-01-02T00:00:00.000Z'),
      },
    });
    const preservedMedia = await prisma!.media.create({
      data: {
        url: '',
        path: `${group.id}/spa91-purge-preserved.jpg`,
        hash: 'spa91-purge-preserved-hash',
        stemKey: 'spa91-purge-preserved',
        ownerId: owner.user.id,
        groupId: group.id,
        albums: { connect: { id: trashedChild.id } },
      },
    });

    try {
      const editorResponse = await request('/gallery/album/trash', editor.accessToken, 'DELETE', {
        groupIds: [group.id],
      });
      expect(editorResponse.status).toBe(200);
      expect(await editorResponse.json()).toMatchObject({ count: 0, albumIds: [] });

      const removed = await request('/gallery/album/trash', owner.accessToken, 'DELETE', {
        groupIds: [group.id],
      });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toMatchObject({
        action: 'delete-permanently',
        count: 2,
      });
      expect(
        (await prisma!.album.findMany({ where: { id: { in: [trashedParent.id, trashedChild.id] } } })).length
      ).toBe(0);
      expect(await prisma!.album.findUnique({ where: { id: activeAlbum.id } })).not.toBeNull();
      expect(await prisma!.media.findUnique({ where: { id: preservedMedia.id } })).not.toBeNull();

      const repeated = await request('/gallery/album/trash', owner.accessToken, 'DELETE', {
        groupIds: [group.id],
      });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toMatchObject({ count: 0, albumIds: [] });
    } finally {
      await prisma!.album.deleteMany({ where: { groupId: group.id } });
      await prisma!.media.deleteMany({ where: { id: preservedMedia.id } });
      await prisma!.group.delete({ where: { id: group.id } });
    }
  });

  it('removes only requested album membership and refreshes album metadata', async () => {
    const personalGroup = await prisma!.group.findFirstOrThrow({
      where: { ownerId: owner.user.id, personal: true },
      select: { id: true },
    });
    const newestDate = new Date('2025-05-10T12:00:00.000Z');
    const olderDate = new Date('2024-02-10T12:00:00.000Z');
    const removedPhoto = await prisma!.media.create({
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
    const retainedPhoto = await prisma!.media.create({
      data: {
        url: '',
        path: 'shared-group/spa89-retained.jpg',
        thumbnailPath: 'shared-group/spa89-retained.jpg',
        hash: 'spa89-retained-hash',
        stemKey: 'spa89-retained',
        capturedAt: olderDate,
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const personalPhoto = await prisma!.media.create({
      data: {
        url: '',
        path: `${personalGroup.id}/spa89-private.jpg`,
        hash: 'spa89-private-hash',
        stemKey: 'spa89-private',
        capturedAt: olderDate,
        ownerId: owner.user.id,
        groupId: personalGroup.id,
      },
    });
    const parentAlbum = await prisma!.album.create({
      data: {
        name: 'SPA-89 parent',
        capturedAt: newestDate,
        ownerId: owner.user.id,
        groupId: 'shared-group',
      },
    });
    const targetAlbum = await prisma!.album.create({
      data: {
        name: 'SPA-89 target',
        capturedAt: newestDate,
        ownerId: owner.user.id,
        groupId: 'shared-group',
        parentId: parentAlbum.id,
        media: { connect: [{ id: removedPhoto.id }, { id: retainedPhoto.id }] },
      },
    });
    const otherAlbum = await prisma!.album.create({
      data: {
        name: 'SPA-89 other membership',
        capturedAt: newestDate,
        ownerId: owner.user.id,
        groupId: 'shared-group',
        media: { connect: { id: removedPhoto.id } },
      },
    });

    try {
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}/photos`, reader.accessToken, 'DELETE', {
            photoIds: [removedPhoto.id],
          })
        ).status
      ).toBe(403);
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}/photos`, outsider.accessToken, 'DELETE', {
            photoIds: [removedPhoto.id],
          })
        ).status
      ).toBe(403);
      expect(
        (
          await request(`/gallery/album/${targetAlbum.id}/photos`, editor.accessToken, 'DELETE', {
            photoIds: [personalPhoto.id],
          })
        ).status
      ).toBe(400);

      const missing = await request(`/gallery/album/${targetAlbum.id}/photos`, editor.accessToken, 'DELETE', {
        photoIds: [removedPhoto.id, 'missing-photo'],
      });
      expect(missing.status).toBe(400);
      expect(
        (
          await prisma!.album.findUniqueOrThrow({
            where: { id: targetAlbum.id },
            select: { media: { select: { id: true } } },
          })
        ).media
      ).toHaveLength(2);

      const flattenedResponse = await request(
        `/gallery?parentAlbumId=${parentAlbum.id}&viewMode=photos-only`,
        reader.accessToken
      );
      expect(flattenedResponse.status).toBe(200);
      const flattened = (await flattenedResponse.json()) as {
        items: { id: string; parentAlbumId?: string | null }[];
      };
      expect(flattened.items.find(({ id }) => id === removedPhoto.id)?.parentAlbumId).toBeUndefined();

      const directResponse = await request(
        `/gallery?parentAlbumId=${targetAlbum.id}&viewMode=photos-only`,
        reader.accessToken
      );
      expect(directResponse.status).toBe(200);
      const direct = (await directResponse.json()) as {
        items: { id: string; parentAlbumId?: string | null }[];
      };
      expect(direct.items.find(({ id }) => id === removedPhoto.id)?.parentAlbumId).toBe(targetAlbum.id);

      const removed = await request(`/gallery/album/${targetAlbum.id}/photos`, editor.accessToken, 'DELETE', {
        photoIds: [removedPhoto.id, removedPhoto.id],
      });
      expect(removed.status).toBe(200);
      const removedBody = (await removed.json()) as { updatedAt: string; photoIds: string[]; photoCount: number };
      expect(removedBody).toMatchObject({
        id: targetAlbum.id,
        photoIds: [retainedPhoto.id],
        photoCount: 1,
      });

      const repeated = await request(`/gallery/album/${targetAlbum.id}/photos`, editor.accessToken, 'DELETE', {
        photoIds: [removedPhoto.id],
      });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toMatchObject({
        updatedAt: removedBody.updatedAt,
        photoIds: [retainedPhoto.id],
        photoCount: 1,
      });

      const updatedTarget = await prisma!.album.findUniqueOrThrow({
        where: { id: targetAlbum.id },
        include: { media: { select: { id: true } } },
      });
      const updatedParent = await prisma!.album.findUniqueOrThrow({ where: { id: parentAlbum.id } });
      const preservedOtherAlbum = await prisma!.album.findUniqueOrThrow({
        where: { id: otherAlbum.id },
        include: { media: { select: { id: true } } },
      });
      const preservedPhoto = await prisma!.media.findUniqueOrThrow({
        where: { id: removedPhoto.id },
        include: { files: { select: { id: true } } },
      });

      expect(updatedTarget.media).toEqual([{ id: retainedPhoto.id }]);
      expect(updatedTarget.capturedAt?.toISOString()).toBe(olderDate.toISOString());
      expect(updatedParent.capturedAt?.toISOString()).toBe(olderDate.toISOString());
      expect(preservedOtherAlbum.media).toEqual([{ id: removedPhoto.id }]);
      expect(preservedPhoto.deletedAt).toBeNull();
      expect(preservedPhoto.files.map(({ id }) => id).sort()).toEqual(
        removedPhoto.files.map(({ id }) => id).sort()
      );

      const galleryResponse = await request(
        `/gallery?parentAlbumId=${parentAlbum.id}&viewMode=albums-only`,
        reader.accessToken
      );
      expect(galleryResponse.status).toBe(200);
      const gallery = (await galleryResponse.json()) as {
        items: { id: string; thumbnailPath?: string; photoCount?: number }[];
      };
      expect(gallery.items.find(({ id }) => id === targetAlbum.id)).toMatchObject({
        photoCount: 1,
        thumbnailPath: `/api/gallery/photo/${retainedPhoto.id}/thumbnail`,
      });

      const emptied = await request(`/gallery/album/${targetAlbum.id}/photos`, editor.accessToken, 'DELETE', {
        photoIds: [retainedPhoto.id],
      });
      expect(emptied.status).toBe(200);
      expect(await emptied.json()).toMatchObject({
        photoIds: [],
        photoCount: 0,
        capturedAt: null,
      });
      const emptyParent = await prisma!.album.findUniqueOrThrow({ where: { id: parentAlbum.id } });
      expect(emptyParent.capturedAt).toBeNull();
    } finally {
      await prisma!.album.deleteMany({ where: { id: { in: [targetAlbum.id, otherAlbum.id] } } });
      await prisma!.album.deleteMany({ where: { id: parentAlbum.id } });
      await prisma!.media.deleteMany({
        where: { id: { in: [removedPhoto.id, retainedPhoto.id, personalPhoto.id] } },
      });
    }
  });

  it('scans only known group roots and reports reserved or unknown roots', async () => {
    const groupRoot = join(tempDir!, 'storage', 'shared-group', 'collection', 'nested');
    const backupRoot = join(tempDir!, 'storage', '_backups', 'source', 'photos');
    const unknownRoot = join(tempDir!, 'storage', 'unknown-root');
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

    expect((await request('/gallery/scan', editor.accessToken, 'POST')).status).toBe(403);
    expect((await request('/gallery/scan/status', editor.accessToken)).status).toBe(403);
    const started = await request('/gallery/scan', serverOwner.accessToken, 'POST');
    expect(started.status).toBe(201);
    expect(((await started.json()) as { status: string }).status).toBe('running');
    const report = await waitForGalleryScan(serverOwner.accessToken);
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

    const indexed = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/nested/scan-photo.bin' },
      include: { media: true },
    });
    const scannedMediaId = indexed.media.id;
    expect(indexed.media.groupId).toBe('shared-group');
    expect(indexed.media.stemKey).toBe('collection/nested/scan-photo');
    expect(
      await prisma!.mediaFile.findFirst({
        where: { path: { startsWith: '_backups' } },
      })
    ).toBeNull();

    await prisma!.album.update({
      where: { id: linkedAlbumId },
      data: { media: { connect: { id: scannedMediaId } } },
    });
    const movedPath = join(tempDir!, 'storage', 'shared-group', 'collection', 'scan-photo.bin');
    await rename(join(groupRoot, 'scan-photo.bin'), movedPath);

    expect((await request('/gallery/scan', serverOwner.accessToken, 'POST')).status).toBe(201);
    const movedReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(movedReport.movedFiles).toBeGreaterThan(0);
    const moved = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(moved.mediaId).toBe(scannedMediaId);
    const preservedAlbum = await prisma!.album.findUniqueOrThrow({
      where: { id: linkedAlbumId },
      include: { media: { where: { id: scannedMediaId }, select: { id: true } } },
    });
    expect(preservedAlbum.media).toEqual([{ id: scannedMediaId }]);

    await prisma!.mediaFile.deleteMany({ where: { mediaId: scannedMediaId } });
    expect((await request('/gallery/scan', serverOwner.accessToken, 'POST')).status).toBe(201);
    const rebuiltReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(rebuiltReport.movedFiles).toBeGreaterThan(0);
    const rebuilt = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(rebuilt.mediaId).toBe(scannedMediaId);

    expect((await request('/gallery/scan', serverOwner.accessToken, 'POST')).status).toBe(201);
    const incrementalReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(incrementalReport.skippedFiles).toBeGreaterThan(0);

    await writeFile(movedPath, 'changed scanned group data with a different size');
    expect((await request('/gallery/scan', serverOwner.accessToken, 'POST')).status).toBe(201);
    const changedReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(changedReport.indexedFiles).toBeGreaterThan(0);
    const changed = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/collection/scan-photo.bin' },
    });
    expect(changed.mediaId).toBe(scannedMediaId);
    expect(changed.hash).toBe(
      createHash('sha256').update('changed scanned group data with a different size').digest('hex')
    );

    await rm(movedPath, { force: true });
    expect((await request('/gallery/scan', serverOwner.accessToken, 'POST')).status).toBe(201);
    await waitForGalleryScan(serverOwner.accessToken);
    const unavailable = await prisma!.mediaFile.findFirstOrThrow({ where: { id: changed.id } });
    expect(unavailable.available).toBe(false);
    expect(await prisma!.media.findUnique({ where: { id: scannedMediaId } })).not.toBeNull();
  }, 120_000);

  it('supports index, organization, reset, and reset-and-organize scans safely', async () => {
    const spa84StorageRoot = join(tempDir!, 'storage', 'shared-group');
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

    const indexStarted = await request('/gallery/scan', serverOwner.accessToken, 'POST');
    expect(indexStarted.status).toBe(201);
    expect(((await indexStarted.json()) as { status: string }).status).toBe('running');
    const indexReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(indexReport.status).toBe('completed');
    expect(indexReport.mode).toBe('index');
    expect(indexReport.reset).toBe(false);
    expect(indexReport.movedItems).toBe(0);
    expect(indexReport.collisionRenamedItems).toBe(0);

    expect(await readFile(join(indexSource, 'spa84-sidecar.jpg'), 'utf8')).toBe('spa84 sidecar main');
    expect(await readFile(join(indexSource, 'spa84-sidecar.jpg.xmp'), 'utf8')).toBe('spa84 sidecar metadata');
    expect(await readFile(join(collisionOneSource, 'spa84-collision.bin'), 'utf8')).toBe('spa84 collision one');
    expect(await readFile(join(failureSource, 'spa84-failure.jpg'), 'utf8')).toBe('spa84 failure main');

    const sidecarMain = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-index/spa84-sidecar.jpg' },
      include: { media: { include: { files: true } } },
    });
    const sidecarMediaId = sidecarMain.media.id;
    const sidecarFileIds = sidecarMain.media.files.map((file) => file.id).sort();

    const collisionFiles = await prisma!.mediaFile.findMany({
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

    const failureMain = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-failure/spa84-failure.jpg' },
      include: { media: { include: { files: true } } },
    });
    const failureMediaId = failureMain.media.id;
    const failureSidecar = failureMain.media.files.find((file) => file.path.endsWith('.jpg.xmp'));
    expect(failureSidecar).toBeDefined();
    const failureSidecarFileId = failureSidecar!.id;
    const failureFileIds = failureMain.media.files.map((file) => file.id).sort();

    await prisma!.mediaFile.update({
      where: { id: failureSidecarFileId },
      data: { originalName: '../broken.xmp' },
    });

    const partialMain = await prisma!.mediaFile.findFirstOrThrow({
      where: { path: 'shared-group/spa84-partial/spa84-partial.bin' },
      include: { media: true },
    });
    const partialMediaId = partialMain.media.id;
    const partialFileId = partialMain.id;

    const spa84CapturedAt = new Date('2023-04-15T12:00:00.000Z');
    await Promise.all([
      prisma!.media.update({ where: { id: sidecarMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma!.media.updateMany({
        where: { id: { in: collisionItems.map((item) => item.mediaId) } },
        data: { capturedAt: spa84CapturedAt },
      }),
      prisma!.media.update({ where: { id: failureMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma!.media.update({ where: { id: partialMediaId }, data: { capturedAt: spa84CapturedAt } }),
      prisma!.album.update({
        where: { id: linkedAlbumId },
        data: { media: { connect: { id: sidecarMediaId } } },
      }),
    ]);

    const partialTargetStored = 'shared-group/_media/2023/04/spa84-partial.bin';
    const partialTarget = join(spa84StorageRoot, '_media', '2023', '04', 'spa84-partial.bin');
    await mkdir(dirname(partialTarget), { recursive: true });
    await rename(join(partialSource, 'spa84-partial.bin'), partialTarget);

    const organizedStarted = await request('/gallery/scan', serverOwner.accessToken, 'POST', {
      mode: 'index-and-organize',
    });
    expect(organizedStarted.status).toBe(201);
    expect(((await organizedStarted.json()) as { status: string }).status).toBe('running');
    const organizedReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(organizedReport.status).toBe('completed');
    expect(organizedReport.mode).toBe('index-and-organize');
    expect(organizedReport.reset).toBe(false);
    expect(organizedReport.movedItems).toBeGreaterThan(0);
    expect(organizedReport.collisionRenamedItems).toBeGreaterThan(0);
    expect(organizedReport.skippedItems).toBeGreaterThan(0);
    expect(organizedReport.movedFiles).toBeGreaterThan(0);
    expect(organizedReport.failedItems).toBeGreaterThan(0);
    expect(organizedReport.failedFiles).toBeGreaterThan(0);

    const storedAbsolute = (storedPath: string) => join(tempDir!, 'storage', ...storedPath.split('/'));
    const organizedSidecar = await prisma!.media.findUniqueOrThrow({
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

    const albumWithSidecar = await prisma!.album.findUniqueOrThrow({
      where: { id: linkedAlbumId },
      include: { media: { where: { id: sidecarMediaId }, select: { id: true } } },
    });
    expect(albumWithSidecar.media).toEqual([{ id: sidecarMediaId }]);

    const organizedCollisions = await Promise.all(
      collisionItems.map((item) =>
        prisma!.media.findUniqueOrThrow({ where: { id: item.mediaId }, include: { files: true } })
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

    const failedItem = await prisma!.media.findUniqueOrThrow({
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

    const reconciledPartial = await prisma!.media.findUniqueOrThrow({
      where: { id: partialMediaId },
      include: { files: true },
    });
    expect(reconciledPartial.path).toBe(partialTargetStored);
    expect(reconciledPartial.files).toHaveLength(1);
    expect(reconciledPartial.files[0].id).toBe(partialFileId);
    expect(reconciledPartial.files[0].path).toBe(partialTargetStored);
    expect((await lstat(partialTarget)).isFile()).toBe(true);

    await prisma!.mediaFile.update({
      where: { id: failureSidecarFileId },
      data: { originalName: 'spa84-failure.jpg.xmp' },
    });
    const retryStarted = await request('/gallery/scan', serverOwner.accessToken, 'POST', {
      mode: 'index-and-organize',
    });
    expect(retryStarted.status).toBe(201);
    expect(((await retryStarted.json()) as { status: string }).status).toBe('running');
    const retryReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(retryReport.status).toBe('completed');
    expect(retryReport.mode).toBe('index-and-organize');
    expect(retryReport.reset).toBe(false);
    expect(retryReport.failedItems).toBe(0);
    expect(retryReport.failedFiles).toBe(0);
    expect(retryReport.movedItems).toBeGreaterThan(0);

    const repairedFailure = await prisma!.media.findUniqueOrThrow({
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

    const resetIndexStarted = await request('/gallery/scan', serverOwner.accessToken, 'POST', {
      mode: 'index',
      reset: true,
    });
    expect(resetIndexStarted.status).toBe(201);
    const resetIndexReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(resetIndexReport).toMatchObject({
      status: 'completed',
      mode: 'index',
      reset: true,
      movedItems: 0,
    });
    expect(resetIndexReport.indexedFiles).toBeGreaterThan(0);
    expect(await prisma!.album.count()).toBe(0);
    expect(
      await prisma!.mediaFile.findFirst({
        where: { path: 'shared-group/spa84-reset/spa84-reset.jpg' },
      })
    ).not.toBeNull();
    expect((await lstat(join(resetSource, 'spa84-reset.jpg'))).isFile()).toBe(true);
    expect((await lstat(join(resetSource, 'spa84-reset.jpg.xmp'))).isFile()).toBe(true);

    const resetOrganizeStarted = await request('/gallery/scan', serverOwner.accessToken, 'POST', {
      mode: 'index-and-organize',
      reset: true,
    });
    expect(resetOrganizeStarted.status).toBe(201);
    const resetOrganizeReport = await waitForGalleryScan(serverOwner.accessToken);
    expect(resetOrganizeReport).toMatchObject({
      status: 'completed',
      mode: 'index-and-organize',
      reset: true,
    });
    expect(resetOrganizeReport.movedItems).toBeGreaterThan(0);

    const resetOrganizedMain = await prisma!.mediaFile.findFirstOrThrow({
      where: {
        originalName: 'spa84-reset.jpg',
        media: { groupId: 'shared-group' },
      },
      include: { media: { include: { files: true } } },
    });
    expect(resetOrganizedMain.path.startsWith('shared-group/_media/')).toBe(true);
    expect(resetOrganizedMain.media.files.map((file) => file.path)).toEqual([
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
    const statsResponse = await request('/gallery/stats', reader.accessToken);
    expect(statsResponse.status).toBe(200);
    const stats = (await statsResponse.json()) as { groups: { groupId: string }[] };
    expect(stats.groups.map((group) => group.groupId)).toEqual(
      expect.arrayContaining(['shared-group', 'personal-reader'])
    );
    expect(stats.groups.map((group) => group.groupId)).not.toContain('personal-owner');

    const galleryResponse = await request('/gallery?groupIds=shared-group', reader.accessToken);
    expect(galleryResponse.status).toBe(200);
    const gallery = (await galleryResponse.json()) as { items: { groupId: string }[] };
    expect(gallery.items.length).toBeGreaterThan(0);
    expect(gallery.items.every((item) => item.groupId === 'shared-group')).toBe(true);
  });

  it('uses a reserved underscore namespace for incoming backups', async () => {
    const incoming = await request('/backups/incoming', serverAdmin.accessToken, 'POST', {
      pairSecret: 'backup-secret',
      schedule: '0 2 * * *',
      copyPhotos: true,
      sourceServerLabel: 'Source',
      sourceServerBaseUrl: 'http://source.example.test',
      sourceServerKey: 'source-layout',
      destinationServerLabel: 'Destination',
      destinationServerBaseUrl: 'http://destination.example.test',
      destinationServerKey: 'destination-layout',
    });

    expect(incoming.status).toBe(201);
    const backup = (await incoming.json()) as { id: string };
    const storedBackup = await prisma!.backup.findUniqueOrThrow({ where: { id: backup.id } });
    expect(storedBackup.destinationPath).toBe(join(tempDir!, 'storage', '_backups', 'source-layout'));
    expect((await lstat(join(tempDir!, 'storage', '_backups', 'source-layout', 'photos'))).isDirectory()).toBe(true);

    const unsafe = await request('/backups/incoming', serverAdmin.accessToken, 'POST', {
      pairSecret: 'backup-secret',
      schedule: '0 2 * * *',
      copyPhotos: true,
      sourceServerLabel: 'Source',
      sourceServerBaseUrl: 'http://source.example.test',
      sourceServerKey: '../outside',
      destinationServerLabel: 'Destination',
      destinationServerBaseUrl: 'http://destination.example.test',
      destinationServerKey: 'destination-unsafe',
    });
    expect(unsafe.status).toBe(201);
    const normalizedBackup = (await unsafe.json()) as { id: string; sourceServerKey: string };
    const normalizedRecord = await prisma!.backup.findUniqueOrThrow({ where: { id: normalizedBackup.id } });
    expect(normalizedBackup.sourceServerKey).toBe('outside');
    expect(normalizedRecord.destinationPath).toBe(join(tempDir!, 'storage', '_backups', 'outside'));
  });

  it('validates request bodies and rejects non-whitelisted fields', async () => {
    expect(
      (
        await request('/gallery/scan', serverOwner.accessToken, 'POST', {
          mode: 'index',
          reset: 'yes',
        })
      ).status
    ).toBe(400);
    expect((await request('/notes', editor.accessToken, 'POST', { groupId: 'shared-group' })).status).toBe(400);
    expect((await request('/gallery?condensed=true', editor.accessToken)).status).toBe(400);
    expect((await request('/gallery/reset-and-scan', serverOwner.accessToken, 'POST', { mode: 'index' })).status).toBe(
      404
    );
    expect(
      (
        await request('/notes', editor.accessToken, 'POST', {
          groupId: 'shared-group',
          content: 'Valid content',
          unexpectedField: true,
        })
      ).status
    ).toBe(400);
    expect((await request('/gallery?unexpected=1', editor.accessToken)).status).toBe(400);
    expect(
      (
        await request('/backups/incoming', owner.accessToken, 'POST', {
          pairSecret: 'secret',
          schedule: '0 * * * *',
          sourceServerLabel: 'Src',
          sourceServerBaseUrl: 'http://127.0.0.1:3100',
          sourceServerKey: 'src',
          destinationServerLabel: 'Dst',
          destinationServerBaseUrl: 'http://127.0.0.2:3100',
          destinationServerKey: 'dst',
          unexpectedField: true,
        })
      ).status
    ).toBe(400);
  });

  it('allows only configured CORS_ORIGINS and drops the hardcoded localhost origin', async () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins(' , ')).toEqual([]);

    const allowed = await request('/notes', editor.accessToken, 'GET', undefined, {
      Origin: 'https://allowed.example',
    });
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://allowed.example');

    const secondAllowed = await request('/notes', editor.accessToken, 'GET', undefined, {
      Origin: 'https://second.example',
    });
    expect(secondAllowed.headers.get('access-control-allow-origin')).toBe('https://second.example');

    const legacyOrigin = await request('/notes', editor.accessToken, 'GET', undefined, {
      Origin: 'http://localhost:8081',
    });
    expect(legacyOrigin.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('logs method, path, status, and duration while redacting authorization and omitting bodies', async () => {
    const spy = vi.spyOn(Logger.prototype, 'log');
    try {
      const response = await request('/notes?sensitiveQuery=secret-query', editor.accessToken, 'POST', {
        groupId: 'shared-group',
        content: 'secret-note-body-content',
      });
      expect(response.status).toBe(201);

      const messages = spy.mock.calls.map(([msg]) => String(msg));
      const entry = messages.find((msg) => msg.startsWith('POST /api/notes '));
      expect(entry).toMatch(/^POST \/api\/notes 201 \d+ms authorization=\[REDACTED\]$/);
      expect(messages.join('\n')).not.toContain('secret-note-body-content');
      expect(messages.join('\n')).not.toContain('secret-query');
      expect(messages.join('\n')).not.toContain(editor.accessToken);
    } finally {
      spy.mockRestore();
    }
  });

  it('rate limits auth endpoints without throttling authenticated resource routes', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const res = await request('/auth/login', undefined, 'POST', {
        email: 'owner@example.test',
        password: 'wrong-password',
      });
      expect(res.status).toBe(401);
    }

    const throttled = await request('/auth/login', undefined, 'POST', {
      email: 'owner@example.test',
      password: 'wrong-password',
    });
    expect(throttled.status).toBe(429);
    expect(await throttled.json()).toMatchObject({
      statusCode: 429,
      message: 'api.common.tooManyRequests',
    });

    expect((await request('/notes', editor.accessToken)).status).toBe(200);
  });

  it("allows readers to view notes but not change another user's note", async () => {
    expect((await request(`/notes/${noteId}`, reader.accessToken)).status).toBe(200);
    expect(
      (
        await request(`/notes/${noteId}`, reader.accessToken, 'PATCH', {
          content: 'Changed',
          updatedAt: noteUpdatedAt,
        })
      ).status
    ).toBe(403);
    expect((await request(`/notes/${noteId}`, outsider.accessToken)).status).toBe(401);
    const edited = await request(`/notes/${noteId}`, editor.accessToken, 'PATCH', {
      content: 'Edited',
      updatedAt: noteUpdatedAt,
    });
    expect(edited.status).toBe(200);
    noteUpdatedAt = ((await edited.json()) as { updatedAt: string }).updatedAt;
  });

  it('rejects traversal, absolute paths, and invalid group IDs across file operations', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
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
      request(`/files?${query('../sentinel.txt')}`, owner.accessToken),
      request(`/files/info?${query('..\\sentinel.txt')}`, owner.accessToken),
      request(`/files/download?${query('../../sentinel.txt')}`, owner.accessToken),
      request(`/files/download?${query('/etc/passwd')}`, owner.accessToken),
      request(`/files/download?${query('C:\\Windows\\file.txt')}`, owner.accessToken),
      request(`/files/download?${query('%252e%252e%252fsentinel.txt')}`, owner.accessToken),
      request(`/files?${query('source.txt', '../other')}`, owner.accessToken),
      request('/files/all', owner.accessToken, 'POST', { items: [{ groupId, path: '../other' }] }),
      request('/files/folder', owner.accessToken, 'POST', { groupId, newPath: '', name: '../other' }),
      fetch(`${baseUrl}/api/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner.accessToken}` },
        body: upload,
      }),
      request('/files', owner.accessToken, 'PATCH', { ...body, fileUri: '../sentinel.txt' }),
      request('/files', owner.accessToken, 'PATCH', { ...body, newPath: '../other' }),
      request('/files', owner.accessToken, 'PATCH', { ...body, fileUri: 'missing.txt', newPath: '../other' }),
      request('/files/copy', owner.accessToken, 'POST', { ...body, fileUri: '../sentinel.txt' }),
      request('/files/copy', owner.accessToken, 'POST', { ...body, newPath: '..\\other' }),
      request('/files/copy', owner.accessToken, 'POST', { ...body, fileUri: 'missing.txt', newPath: '..\\other' }),
      request('/files', owner.accessToken, 'DELETE', { groupId, fileUri: '../sentinel.txt' }),
    ]);

    for (const response of responses) {
      expect(response.status, response.url).toBe(400);
      expect(await response.json()).toMatchObject({ message: 'api.files.invalidPath' });
    }
    expect(await readFile(join(tempDir, 'sentinel.txt'), 'utf8')).toBe('private test data');
    expect((await request(`/files?${query('source.txt', 'missing-group')}`, owner.accessToken)).status).toBe(404);
  });

  it('rejects unsafe group IDs before creating groups or users', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');
    const group = await request('/groups', owner.accessToken, 'POST', { id: '../outside', name: 'Unsafe' });
    expect(group.status).toBe(400);
    expect(await group.json()).toMatchObject({ message: 'api.files.invalidPath' });
    expect(await prisma.group.findUnique({ where: { id: '../outside' } })).toBeNull();

    const unsafeUser = await request('/users', serverOwner.accessToken, 'POST', {
      email: 'unsafe-group@example.test',
      password: 'test-password',
      groupId: '..\\outside',
    });
    expect(unsafeUser.status).toBe(400);
    expect(await unsafeUser.json()).toMatchObject({ message: 'api.files.invalidPath' });
    expect(await prisma.user.findUnique({ where: { email: 'unsafe-group@example.test' } })).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')(
    'rejects a differently cased ID for an existing group directory',
    async () => {
      const response = await request('/groups', owner.accessToken, 'POST', {
        id: 'SHARED-GROUP',
        name: 'Unsafe alias',
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: 'api.files.invalidPath' });
    }
  );

  it('validates uploads and handles rename, replace, and skip collisions without leaking paths', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
    const groupId = 'shared-group';
    const pathPrefix = 'safe-uploads';

    const first = await uploadFile(
      owner.accessToken,
      { groupId, newPath: pathPrefix, name: 'report.txt', conflict: 'rename' },
      'report.txt',
      'first'
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      filePath: string;
      skipped: boolean;
      file: { uri: string; groupId: string };
    };
    expect(firstBody).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
      file: { uri: 'safe-uploads/report.txt', groupId },
    });
    expect(JSON.stringify(firstBody)).not.toContain(tempDir.replace(/\\/g, '\\\\'));

    const availableCheck = await request('/files/upload-check', owner.accessToken, 'POST', {
      groupId,
      newPath: pathPrefix,
      name: 'available.txt',
    });
    expect(availableCheck.status).toBe(201);
    expect(await availableCheck.json()).toMatchObject({
      collision: false,
      suggestedName: 'available.txt',
      canReplace: true,
    });

    const unresolvedCollision = await uploadFile(
      owner.accessToken,
      { groupId, newPath: pathPrefix, name: 'report.txt' },
      'report.txt',
      'collision'
    );
    expect(unresolvedCollision.status).toBe(409);
    expect(await unresolvedCollision.json()).toMatchObject({ message: 'api.files.uploadCollision' });

    const collisionCheck = await request('/files/upload-check', owner.accessToken, 'POST', {
      groupId,
      newPath: pathPrefix,
      name: 'report.txt',
    });
    expect(collisionCheck.status).toBe(201);
    expect(await collisionCheck.json()).toMatchObject({
      collision: true,
      suggestedName: 'report (1).txt',
      canReplace: true,
    });

    await mkdir(join(tempDir, 'files', groupId, pathPrefix, 'folder-name'), { recursive: true });
    const folderCheck = await request('/files/upload-check', owner.accessToken, 'POST', {
      groupId,
      newPath: pathPrefix,
      name: 'folder-name',
    });
    expect(folderCheck.status).toBe(201);
    expect(await folderCheck.json()).toMatchObject({
      collision: true,
      suggestedName: 'folder-name (1)',
      canReplace: false,
    });

    const keepBoth = await uploadFile(
      owner.accessToken,
      { groupId, newPath: pathPrefix, name: 'report.txt', conflict: 'rename' },
      'report.txt',
      'second'
    );
    expect(keepBoth.status).toBe(201);
    expect(await keepBoth.json()).toMatchObject({
      filePath: 'safe-uploads/report (1).txt',
      skipped: false,
      file: { uri: 'safe-uploads/report (1).txt' },
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report (1).txt'), 'utf8')).toBe('second');

    const replace = await uploadFile(
      owner.accessToken,
      { groupId, newPath: pathPrefix, name: 'report.txt', conflict: 'replace' },
      'report.txt',
      'replacement'
    );
    expect(replace.status).toBe(201);
    expect(await replace.json()).toMatchObject({
      filePath: 'safe-uploads/report.txt',
      skipped: false,
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const skip = await uploadFile(
      owner.accessToken,
      { groupId, newPath: pathPrefix, name: 'report.txt', conflict: 'skip' },
      'report.txt',
      'ignored'
    );
    expect(skip.status).toBe(201);
    expect(await skip.json()).toMatchObject({
      message: 'api.files.uploadSkipped',
      filePath: 'safe-uploads/report.txt',
      skipped: true,
    });
    expect(await readFile(join(tempDir, 'files', groupId, pathPrefix, 'report.txt'), 'utf8')).toBe('replacement');

    const missing = new FormData();
    missing.append('groupId', groupId);
    missing.append('newPath', pathPrefix);
    missing.append('name', 'missing.txt');
    const missingResponse = await fetch(`${baseUrl}/api/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      body: missing,
    });
    expect(missingResponse.status).toBe(400);
    expect(await missingResponse.json()).toMatchObject({ message: 'api.files.fileRequired' });

    const updateLimit = await request('/settings', serverOwner.accessToken, 'PATCH', { maxUploadSize: 128 });
    expect(updateLimit.status).toBe(200);
    try {
      const tooLarge = await uploadFile(
        owner.accessToken,
        { groupId, newPath: pathPrefix, name: 'too-large.txt' },
        'too-large.txt',
        'x'.repeat(129)
      );
      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toMatchObject({ message: 'api.files.uploadTooLarge' });
      expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
    } finally {
      expect(
        (
          await request('/settings', serverOwner.accessToken, 'PATCH', {
            maxUploadSize: 10737418240,
          })
        ).status
      ).toBe(200);
    }
  });

  it('round-trips relative paths through folder, upload, list, search, info, download, move, copy, and remove', async () => {
    if (!tempDir || !app) throw new Error('Test app or temporary storage was not initialized');
    const groupId = 'shared-group';
    const folder = await request('/files/folder', owner.accessToken, 'POST', { groupId, newPath: '', name: 'work' });
    expect(folder.status).toBe(201);
    expect(await folder.json()).toMatchObject({ folderDir: 'work' });
    const rootQuery = new URLSearchParams({ groupId, fileUri: '' });
    const rootInfo = await request(`/files/info?${rootQuery}`, owner.accessToken);
    expect(rootInfo.status).toBe(200);
    expect(await rootInfo.json()).toMatchObject({ uri: '', isDirectory: true });

    const upload = new FormData();
    upload.append('groupId', groupId);
    upload.append('newPath', 'work');
    upload.append('name', 'safe.txt');
    upload.append('file', new Blob(['uploaded data']), '..\\safe.txt');
    const uploaded = await fetch(`${baseUrl}/api/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      body: upload,
    });
    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toMatchObject({ filePath: 'work/safe.txt' });

    const { FilesService }: typeof import('../src/services/files.service') = await import(
      join(buildDir, 'services/files.service.js')
    );
    const directSource = join(tempDir, 'direct-upload.txt');
    await writeFile(directSource, 'direct');
    const directUpload = await app.get(FilesService).createFile(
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
        sid: jwtService!.verify<{ sid: string }>(owner.accessToken).sid,
      }
    );
    expect(directUpload.filePath).toBe('work/direct.txt');

    const listing = await request('/files/all', owner.accessToken, 'POST', {
      items: [{ groupId, path: 'work' }],
    });

    expect(listing.status).toBe(201);
    expect(await listing.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'safe.txt', uri: 'work/safe.txt' }),
        expect.objectContaining({ name: 'direct.txt', uri: 'work/direct.txt' }),
      ])
    );
    const query = new URLSearchParams({ groupId, fileUri: 'work/safe.txt' });
    const info = await request(`/files/info?${query}`, owner.accessToken);
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ uri: 'work/safe.txt' });
    const download = await request(`/files/download?${query}`, owner.accessToken);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('uploaded data');
    const search = await request('/files/search?query=safe.txt', owner.accessToken);
    expect(search.status).toBe(200);
    expect(await search.json()).toContainEqual(expect.objectContaining({ groupId, uri: 'work/safe.txt' }));

    expect(
      (
        await request('/files', owner.accessToken, 'PATCH', {
          groupId,
          fileUri: 'work/safe.txt',
          newPath: 'work',
          name: 'moved.txt',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request('/files/copy', owner.accessToken, 'POST', {
          groupId,
          fileUri: 'work/moved.txt',
          newPath: '',
          name: 'copied.txt',
        })
      ).status
    ).toBe(201);
    expect(await readFile(join(tempDir, 'files', groupId, 'copied.txt'), 'utf8')).toBe('uploaded data');
    expect((await request('/files', owner.accessToken, 'DELETE', { groupId, fileUri: 'copied.txt' })).status).toBe(200);
  });

  it('skips outside symlinks in listings and search, and rejects reading or writing through them', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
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

    const listing = await request('/files/all', owner.accessToken, 'POST', { items: [{ groupId, path: '' }] });
    expect(listing.status).toBe(201);
    const entries = (await listing.json()) as { name: string }[];
    expect(entries).toContainEqual(expect.objectContaining({ name: 'inside-link' }));
    expect(entries).not.toContainEqual(expect.objectContaining({ name: 'outside-link' }));
    const insideQuery = new URLSearchParams({ groupId, fileUri: 'inside-link/inside.txt' });
    expect(await (await request(`/files/download?${insideQuery}`, owner.accessToken)).text()).toBe('inside data');

    const outsideQuery = new URLSearchParams({ groupId, fileUri: 'outside-link/outside-secret.txt' });
    const outsideRead = await request(`/files/download?${outsideQuery}`, owner.accessToken);
    expect(outsideRead.status).toBe(400);
    const outsideWrite = await request('/files/folder', owner.accessToken, 'POST', {
      groupId,
      newPath: 'outside-link',
      name: 'forbidden',
    });
    expect(outsideWrite.status).toBe(400);
    for (const endpoint of ['/files', '/files/copy']) {
      const response = await request(endpoint, owner.accessToken, endpoint === '/files' ? 'PATCH' : 'POST', {
        groupId,
        fileUri: 'source.txt',
        newPath: 'outside-link',
        name: 'forbidden.txt',
      });
      expect(response.status).toBe(400);
    }
    const search = await request('/files/search?query=outside-secret', owner.accessToken);
    expect(await search.json()).not.toContainEqual(expect.objectContaining({ groupId }));
    expect(await readFile(join(outside, 'outside-secret.txt'), 'utf8')).toBe('outside data');

    await symlink(outside, join(inside, 'outside-child'), linkType);
    const copy = await request('/files/copy', owner.accessToken, 'POST', {
      groupId,
      fileUri: 'inside-target',
      newPath: '',
      name: 'inside-copy',
    });
    expect(copy.status).toBe(201);
    await expect(lstat(join(groupRoot, 'inside-copy', 'outside-child'))).rejects.toMatchObject({ code: 'ENOENT' });
    const copied = await request('/files/all', owner.accessToken, 'POST', {
      items: [{ groupId, path: 'inside-copy' }],
    });
    expect(await copied.json()).toEqual([expect.objectContaining({ name: 'inside.txt' })]);
  });

  it('does not merge a copied folder into an existing suffix containing an outside symlink', async () => {
    if (!tempDir) throw new Error('Temporary storage was not initialized');
    const groupId = 'shared-group';
    const groupRoot = join(tempDir, 'files', groupId);
    const outside = join(tempDir, 'copy-outside');
    await mkdir(join(groupRoot, 'copy-source', 'nested'), { recursive: true });
    await mkdir(join(groupRoot, 'collision'));
    await mkdir(join(groupRoot, 'collision_copy'));
    await mkdir(outside);
    await writeFile(join(groupRoot, 'copy-source', 'nested', 'file.txt'), 'group data');
    await writeFile(join(outside, 'file.txt'), 'outside data');
    await symlink(
      outside,
      join(groupRoot, 'collision_copy', 'nested'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    const copy = await request('/files/copy', owner.accessToken, 'POST', {
      groupId,
      fileUri: 'copy-source',
      newPath: '',
      name: 'collision',
    });
    expect(copy.status).toBe(201);
    expect(await readFile(join(groupRoot, 'collision_copy_copy', 'nested', 'file.txt'), 'utf8')).toBe('group data');
    expect(await readFile(join(outside, 'file.txt'), 'utf8')).toBe('outside data');
  });

  it('rejects edits and deletes of an owned note after group access is removed', async () => {
    const formerEditor = await createAuthorizedAccount('former-editor');
    const added = await request('/groups/shared-group/add_member', owner.accessToken, 'PATCH', {
      userId: formerEditor.user.id,
      access: 'edit',
    });
    expect(added.status).toBe(200);
    await acceptGroupInvite(formerEditor, 'shared-group');
    const note = await request('/notes', formerEditor.accessToken, 'POST', {
      groupId: 'shared-group',
      content: 'Former editor note',
    });
    expect(note.status).toBe(201);
    const body = (await note.json()) as { id: string; updatedAt: string };
    const id = body.id;
    const removed = await request('/groups/shared-group/remove_member', owner.accessToken, 'PATCH', {
      userId: formerEditor.user.id,
    });
    expect(removed.status).toBe(200);
    expect(
      (
        await request(`/notes/${id}`, formerEditor.accessToken, 'PATCH', {
          content: 'Changed',
          updatedAt: body.updatedAt,
        })
      ).status
    ).toBe(403);
    expect((await request(`/notes/${id}`, formerEditor.accessToken, 'DELETE')).status).toBe(403);
  });

  it('rejects user listing for an ordinary user', async () => {
    expect((await request('/users', reader.accessToken)).status).toBe(403);
  });

  it('rejects user creation by an ordinary user', async () => {
    expect(
      (
        await request('/users', reader.accessToken, 'POST', {
          email: 'unexpected@example.test',
          password: 'test-password',
          groupId: 'unexpected',
        })
      ).status
    ).toBe(403);
  });

  it('rejects user deletion by an ordinary user', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');
    const user = await prisma.user.create({ data: { email: 'deletable@example.test', password: 'test-password' } });
    expect(
      (
        await request(`/users/${user.id}`, reader.accessToken, 'DELETE', {
          personalGroupAction: 'transfer',
        })
      ).status
    ).toBe(403);
  });

  it('rejects role escalation by an ordinary user', async () => {
    expect((await request(`/users/${reader.user.id}`, reader.accessToken, 'PATCH', { role: 'admin' })).status).toBe(
      403
    );
  });

  it('restricts user creation roles to owner, hashes passwords, and omits password from responses', async () => {
    if (!prisma || !usersService || !authService) throw new Error('Services were not initialized');

    const serviceCreated = await usersService.create({
      email: 'service-direct@example.test',
      password: 'direct-password',
      role: 'admin',
      groupId: 'personal-service-direct',
    });
    expect(serviceCreated.role).toBe('user');
    expect(serviceCreated).not.toHaveProperty('password');

    const adminCreateRes = await request('/users', serverAdmin.accessToken, 'POST', {
      email: 'created-by-admin@example.test',
      password: 'admin-created-password',
      name: 'Created By Admin',
      role: 'admin',
    });
    expect(adminCreateRes.status).toBe(201);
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

    const ownerAdminRes = await request('/users', serverOwner.accessToken, 'POST', {
      email: 'created-admin@example.test',
      password: 'owner-created-password',
      role: 'admin',
    });
    expect(ownerAdminRes.status).toBe(201);
    const ownerCreatedAdmin = (await ownerAdminRes.json()) as Record<string, unknown> & { id: string; role: string };
    expect(ownerCreatedAdmin.role).toBe('admin');
    expect(ownerCreatedAdmin).not.toHaveProperty('password');

    const ownerSecondOwnerRes = await request('/users', serverOwner.accessToken, 'POST', {
      email: 'second-owner@example.test',
      password: 'owner-created-password',
      role: 'owner',
      groupId: 'personal-second-owner',
    });
    expect(ownerSecondOwnerRes.status).toBe(403);
  });

  it('restricts user listing and user detail lookups while keeping search minimal', async () => {
    const adminListRes = await request('/users', serverAdmin.accessToken);
    expect(adminListRes.status).toBe(200);
    const listedUsers = (await adminListRes.json()) as Record<string, unknown>[];
    expect(listedUsers.length).toBeGreaterThan(0);
    for (const item of listedUsers) {
      expect(item).not.toHaveProperty('password');
    }

    const selfDetailRes = await request(`/users/${reader.user.id}`, reader.accessToken);
    expect(selfDetailRes.status).toBe(200);
    expect((await selfDetailRes.json()) as Record<string, unknown>).not.toHaveProperty('password');

    expect((await request(`/users/${editor.user.id}`, reader.accessToken)).status).toBe(403);
    expect((await request(`/users/${editor.user.id}`, serverAdmin.accessToken)).status).toBe(200);

    const searchRes = await request('/users/search/reader@example.test', editor.accessToken);
    expect(searchRes.status).toBe(200);
    const searchResults = (await searchRes.json()) as Record<string, unknown>[];
    expect(searchResults.length).toBeGreaterThan(0);
    for (const item of searchResults) {
      expect(Object.keys(item).sort()).toEqual(['email', 'id', 'name']);
    }
  });

  it('enforces PATCH /users/:id ownership, owner-only role updates, and bcrypt password hashing', async () => {
    if (!prisma || !authService) throw new Error('Services were not initialized');

    const selfUpdateRes = await request(`/users/${reader.user.id}`, reader.accessToken, 'PATCH', {
      name: 'Reader Self Name',
      settings: { theme: 'dark' },
    });
    expect(selfUpdateRes.status).toBe(200);
    const selfUpdated = (await selfUpdateRes.json()) as Record<string, unknown>;
    expect(selfUpdated).toMatchObject({ id: reader.user.id, name: 'Reader Self Name', settings: { theme: 'dark' } });
    expect(selfUpdated).not.toHaveProperty('password');

    expect((await request(`/users/${editor.user.id}`, reader.accessToken, 'PATCH', { name: 'Tampered' })).status).toBe(
      403
    );
    expect(
      (await request(`/users/${reader.user.id}`, reader.accessToken, 'PATCH', { email: 'new-reader@example.test' }))
        .status
    ).toBe(403);
    expect(
      (await request(`/users/${reader.user.id}`, reader.accessToken, 'PATCH', { password: 'unverified-password' }))
        .status
    ).toBe(403);

    expect(
      (await request(`/users/${editor.user.id}`, serverAdmin.accessToken, 'PATCH', { role: 'admin' })).status
    ).toBe(403);
    expect(
      (
        await request(`/users/${serverOwner.user.id}`, serverAdmin.accessToken, 'PATCH', {
          password: 'admin-takeover-password',
        })
      ).status
    ).toBe(403);

    const promoteRes = await request(`/users/${outsider.user.id}`, serverOwner.accessToken, 'PATCH', {
      role: 'admin',
    });
    expect(promoteRes.status).toBe(200);
    expect(((await promoteRes.json()) as { role: string }).role).toBe('admin');

    expect(
      (await request(`/users/${outsider.user.id}`, serverAdmin.accessToken, 'PATCH', { name: 'Admin Vs Admin' })).status
    ).toBe(403);

    const demoteRes = await request(`/users/${outsider.user.id}`, serverOwner.accessToken, 'PATCH', {
      role: 'user',
    });
    expect(demoteRes.status).toBe(200);
    expect(((await demoteRes.json()) as { role: string }).role).toBe('user');

    expect(
      (await request(`/users/${outsider.user.id}`, serverOwner.accessToken, 'PATCH', { role: 'owner' })).status
    ).toBe(403);
    expect(
      (await request(`/users/${serverOwner.user.id}`, serverOwner.accessToken, 'PATCH', { role: 'admin' })).status
    ).toBe(403);

    const passwordResetRes = await request(`/users/${outsider.user.id}`, serverAdmin.accessToken, 'PATCH', {
      password: 'rotated-by-admin-password',
    });
    expect(passwordResetRes.status).toBe(200);
    expect((await passwordResetRes.json()) as Record<string, unknown>).not.toHaveProperty('password');

    const storedOutsider = await prisma.user.findUniqueOrThrow({ where: { id: outsider.user.id } });
    expect(storedOutsider.password).not.toBe('rotated-by-admin-password');
    expect(await compare('rotated-by-admin-password', storedOutsider.password)).toBe(true);
    await expect(
      authService.login({ email: 'outsider@example.test', password: 'rotated-by-admin-password' })
    ).resolves.toMatchObject({ user: { id: outsider.user.id } });
  });

  it('supports /users/me profile color updates and verified password changes', async () => {
    if (!authService) throw new Error('AuthService was not initialized');
    const account = await createAuthorizedAccount('profile-flow');

    const profileRes = await request('/users/me', account.accessToken);
    expect(profileRes.status).toBe(200);
    expect(await profileRes.json()).toMatchObject({ id: account.user.id, email: account.user.email, color: null });

    const invalidProfileRes = await request('/users/me', account.accessToken, 'PATCH', {
      color: 'not-a-color',
    });
    expect(invalidProfileRes.status).toBe(400);

    const updateRes = await request('/users/me', account.accessToken, 'PATCH', {
      name: 'Profile Flow',
      color: '#7c3aed',
    });
    expect(updateRes.status).toBe(200);
    expect(await updateRes.json()).toMatchObject({
      id: account.user.id,
      name: 'Profile Flow',
      color: '#7c3aed',
    });

    expect(
      (
        await request('/users/me', account.accessToken, 'PATCH', {
          email: 'changed@example.test',
        })
      ).status
    ).toBe(400);
    expect(
      (
        await request('/users/me/password', account.accessToken, 'POST', {
          currentPassword: 'incorrect',
          newPassword: 'NewPassword1',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request('/users/me/password', account.accessToken, 'POST', {
          currentPassword: 'test-password',
          newPassword: 'weak',
        })
      ).status
    ).toBe(400);

    const passwordRes = await request('/users/me/password', account.accessToken, 'POST', {
      currentPassword: 'test-password',
      newPassword: 'NewPassword1',
    });
    expect(passwordRes.status).toBe(204);
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(authService.login({ email: account.user.email, password: 'NewPassword1' })).resolves.toMatchObject({
      user: { id: account.user.id, color: '#7c3aed' },
    });
  });

  it('disables regular users immediately and allows an authorized admin to enable them again', async () => {
    if (!prisma || !authService) throw new Error('Services were not initialized');
    const account = await createAuthorizedAccount('disable-target');

    expect(
      (
        await request(`/users/${account.user.id}`, reader.accessToken, 'PATCH', {
          disabled: true,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(`/users/${serverAdmin.user.id}`, serverAdmin.accessToken, 'PATCH', {
          disabled: true,
        })
      ).status
    ).toBe(403);

    const disabled = await request(`/users/${account.user.id}`, serverAdmin.accessToken, 'PATCH', {
      disabled: true,
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ id: account.user.id, disabledAt: expect.any(String) });
    expect(await prisma.session.count({ where: { userId: account.user.id } })).toBe(0);
    expect((await request('/users/me', account.accessToken)).status).toBe(401);
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken })).status).toBe(
      401
    );
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
    const disabledSearch = await request('/users/search/disable-target@example.test', serverOwner.accessToken);
    expect(await disabledSearch.json()).toEqual([]);

    const enabled = await request(`/users/${account.user.id}`, serverAdmin.accessToken, 'PATCH', {
      disabled: false,
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toMatchObject({ id: account.user.id, disabledAt: null });
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).resolves.toMatchObject({
      user: { id: account.user.id },
    });
  });

  it('allows owner and admin to delete regular users while protecting owner and admin accounts', async () => {
    if (!prisma) throw new Error('Prisma was not initialized');

    const targetUser = await prisma.user.create({
      data: { email: 'removable-user@example.test', password: 'removable-password', role: 'user' },
    });
    const targetAdmin = await prisma.user.create({
      data: { email: 'removable-admin@example.test', password: 'removable-password', role: 'admin' },
    });

    expect(
      (
        await request(`/users/${serverOwner.user.id}`, serverAdmin.accessToken, 'DELETE', {
          personalGroupAction: 'transfer',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(`/users/${targetAdmin.id}`, serverAdmin.accessToken, 'DELETE', {
          personalGroupAction: 'transfer',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(`/users/${serverOwner.user.id}`, serverOwner.accessToken, 'DELETE', {
          personalGroupAction: 'transfer',
        })
      ).status
    ).toBe(403);

    const adminDeleteUserRes = await request(`/users/${targetUser.id}`, serverAdmin.accessToken, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(adminDeleteUserRes.status).toBe(200);
    expect((await adminDeleteUserRes.json()) as Record<string, unknown>).not.toHaveProperty('password');

    const ownerDeleteAdminRes = await request(`/users/${targetAdmin.id}`, serverOwner.accessToken, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(ownerDeleteAdminRes.status).toBe(200);
    expect((await ownerDeleteAdminRes.json()) as Record<string, unknown>).not.toHaveProperty('password');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: targetUser.id } })).deletedAt).toBeInstanceOf(Date);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: targetAdmin.id } })).deletedAt).toBeInstanceOf(Date);
  });

  it('transfers a deleted user personal group and content to the managing account', async () => {
    if (!prisma || !authService) throw new Error('Prisma was not initialized');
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

    const deleted = await request(`/users/${account.user.id}`, serverAdmin.accessToken, 'DELETE', {
      personalGroupAction: 'transfer',
    });
    expect(deleted.status).toBe(200);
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
    expect((await request('/users/me', account.accessToken)).status).toBe(401);
    await expect(authService.login({ email: account.user.email, password: 'test-password' })).rejects.toMatchObject({
      status: 401,
    });
  });

  it('deletes a user personal group data and keeps the account as a soft-deleted record', async () => {
    if (!prisma || !tempDir) throw new Error('Services were not initialized');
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

    const deleted = await request(`/users/${account.user.id}`, serverOwner.accessToken, 'DELETE', {
      personalGroupAction: 'delete',
    });
    expect(deleted.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: account.user.id } })).deletedAt).toBeInstanceOf(Date);
    expect((await prisma.group.findUniqueOrThrow({ where: { id: personalGroup.id } })).deletedAt).toBeInstanceOf(Date);
    expect(await prisma.note.findUnique({ where: { id: note.id } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: media.id } })).toBeNull();
    await expect(lstat(fileGroupPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(storageGroupPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const listed = (await (await request('/users', serverOwner.accessToken)).json()) as { id: string }[];
    expect(listed.some((user) => user.id === account.user.id)).toBe(false);
  });
});

describe('session security', () => {
  it('stores hashed tokens, rotates them with a sliding expiry, and revokes a reused token family', async () => {
    if (!prisma || !authService || !jwtService) throw new Error('Services were not initialized');
    const created = await request('/users', serverOwner.accessToken, 'POST', {
      email: 'session-family@example.test',
      password: 'test-password',
      groupId: 'session-family',
    });
    expect(created.status).toBe(201);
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

    const listed = await request('/auth/sessions', first.accessToken);
    expect(listed.status).toBe(200);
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

    const refreshedResponse = await request('/auth/refresh', undefined, 'POST', { refreshToken: first.refreshToken });
    expect(refreshedResponse.status).toBe(200);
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
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: first.refreshToken })).status).toBe(401);
    expect((await request(`/users/${first.user.id}`, refreshed.accessToken)).status).toBe(401);
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: refreshed.refreshToken })).status).toBe(
      401
    );
    expect((await request(`/users/${other.user.id}`, other.accessToken)).status).toBe(200);
    const remaining = await request('/auth/sessions', other.accessToken);
    expect(await remaining.json()).toEqual([expect.objectContaining({ deviceLabel: 'Other device', isCurrent: true })]);
  });

  it('revokes the family if the same refresh token is used concurrently', async () => {
    if (!authService) throw new Error('AuthService was not initialized');
    const account = await authService.login({ email: 'owner@example.test', password: 'test-password' });
    const responses = await Promise.all([
      request('/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken }),
      request('/auth/refresh', undefined, 'POST', { refreshToken: account.refreshToken }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    const winner = (await responses.find((response) => response.status === 200)!.json()) as Account;
    expect((await request(`/users/${account.user.id}`, winner.accessToken)).status).toBe(401);
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: winner.refreshToken })).status).toBe(401);
  });

  it('restricts session revocation to the account and immediately revokes access', async () => {
    if (!authService || !jwtService) throw new Error('Services were not initialized');
    const credentials = { email: 'owner@example.test', password: 'test-password' };
    const current = await authService.login(credentials);
    const other = await authService.login(credentials);
    const outsiderSession = await authService.login({ email: 'editor@example.test', password: 'test-password' });
    const currentId = jwtService.verify<{ sid: string }>(current.accessToken).sid;
    const otherId = jwtService.verify<{ sid: string }>(other.accessToken).sid;
    const outsiderId = jwtService.verify<{ sid: string }>(outsiderSession.accessToken).sid;

    expect((await request(`/auth/sessions/${outsiderId}`, current.accessToken, 'DELETE')).status).toBe(404);
    expect((await request(`/users/${outsiderSession.user.id}`, outsiderSession.accessToken)).status).toBe(200);
    expect((await request(`/auth/sessions/${otherId}`, current.accessToken, 'DELETE')).status).toBe(204);
    expect((await request(`/users/${other.user.id}`, other.accessToken)).status).toBe(401);
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: other.refreshToken })).status).toBe(401);
    expect((await request(`/users/${current.user.id}`, current.accessToken)).status).toBe(200);
    expect((await request(`/auth/sessions/${currentId}`, current.accessToken, 'DELETE')).status).toBe(204);
    expect((await request(`/users/${current.user.id}`, current.accessToken)).status).toBe(401);
  });

  it('logs out only the current session and rejects expired or legacy sessions', async () => {
    if (!authService || !jwtService || !prisma) throw new Error('Services were not initialized');
    const credentials = { email: 'reader@example.test', password: 'test-password' };
    const current = await authService.login(credentials);
    const other = await authService.login(credentials);
    expect((await request('/auth/logout', undefined, 'POST')).status).toBe(401);
    expect((await request('/auth/sessions')).status).toBe(401);
    expect((await request('/auth/logout', current.accessToken, 'POST')).status).toBe(204);
    expect((await request(`/users/${current.user.id}`, current.accessToken)).status).toBe(401);
    expect((await request('/auth/refresh', undefined, 'POST', { refreshToken: current.refreshToken })).status).toBe(
      401
    );
    expect((await request(`/users/${other.user.id}`, other.accessToken)).status).toBe(200);

    const legacy = jwtService.sign({ sub: other.user.id, email: other.user.email, role: 'user', typ: 'refresh' });
    await expect(authService.refresh({ refreshToken: legacy })).rejects.toMatchObject({ status: 401 });
    await expect(authService.refresh({ refreshToken: other.accessToken })).rejects.toMatchObject({ status: 401 });
    const legacyAccess = jwtService.sign({ sub: other.user.id, email: other.user.email, role: 'user', typ: 'access' });
    expect((await request(`/users/${other.user.id}`, legacyAccess)).status).toBe(401);
    const otherId = jwtService.verify<{ sid: string }>(other.accessToken).sid;
    await prisma.session.update({ where: { id: otherId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(`/users/${other.user.id}`, other.accessToken)).status).toBe(401);
    await expect(authService.refresh({ refreshToken: other.refreshToken })).rejects.toMatchObject({ status: 401 });
  });
});
