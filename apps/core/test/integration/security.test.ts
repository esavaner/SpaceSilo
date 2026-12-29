import { InternalServerErrorException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AuthResponse as Account, SessionResponse } from '@repo/shared/server';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../fixtures/core';
import { AppLogger } from '#build/common/app-logger';
import { type SharedShelf, startSharedShelf } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  vi.stubEnv('CORS_ORIGINS', 'https://allowed.example, https://second.example');
  team = await startSharedShelf();
}, 120_000);

it('signs access tokens with the trimmed, configured secret', () => {
  const { serverOwner } = team;
  const verifier = new JwtService({ secret: process.env.JWT_SECRET!.trim() });
  expect(verifier.verify(serverOwner.accessToken)).toMatchObject({ sub: serverOwner.user.id, typ: 'access' });
});

it('rejects tokens signed with a different secret', async () => {
  const { serverOwner, expectRequest } = team;
  const forged = new JwtService({ secret: 'another-instance-secret-at-least-32-chars' }).sign({
    sub: serverOwner.user.id,
    email: serverOwner.user.email,
    role: 'owner',
    typ: 'access',
  });
  await expectRequest(401, '/users', { accessToken: forged });
  await expectRequest(200, '/users', serverOwner);
});

it('only lets the server owner set retention and exposes just the period to signed-in users', async () => {
  const { serverOwner, serverAdmin, owner, editor, reader, shelfAdmin, outsider, requestJson, expectRequest } = team;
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

it('lets only the owner control availability while preserving owner recovery access', async () => {
  const {
    prisma,
    tempDir,
    serverOwner,
    serverAdmin,
    reader,
    authService,
    requestJson,
    expectRequest,
    fileViewerQuery,
  } = team;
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
      await expect(authService.login({ email: account.user.email, password: 'Test-password1' })).rejects.toMatchObject({
        status: 503,
        response: { message: 'api.serverDisabled' },
      });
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
    await expect(authService.refresh({ refreshToken: serverOwner.refreshToken })).resolves.toMatchObject(ownerSession);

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

it('only accepts private, pending HTTPS backup pairs and never exposes their keys or paths', async () => {
  const { prisma, serverOwner, serverAdmin, owner, shelfAdmin, requestJson, expectRequest } = team;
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
  const { serverOwner, owner, editor, expectRequest } = team;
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
  const { editor, request } = team;
  for (const origin of ['https://allowed.example', 'https://second.example', 'http://localhost:8081']) {
    const response = await request('/notes', editor, 'GET', undefined, { Origin: origin });
    expect(response.headers.get('access-control-allow-origin')).toBe(
      origin === 'http://localhost:8081' ? null : origin
    );
  }
});

it('logs compact requests by severity without headers, query strings or bodies', async () => {
  const { serverOwner, editor, usersService, expectRequest } = team;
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
  const { serverOwner, usersService, requestJson } = team;
  using findAll = vi.spyOn(usersService, 'findAll');
  for (const error of [new InternalServerErrorException('private path'), new Error('private path')]) {
    findAll.mockRejectedValueOnce(error);
    const body = await requestJson(500, '/users', serverOwner);
    expect(body).toMatchObject({ statusCode: 500, message: 'api.commonInternalServerError' });
    expect(JSON.stringify(body)).not.toContain('private path');
  }
});

it('returns a stable key without framework text or query parameters for missing routes', async () => {
  const { owner, requestJson } = team;
  const body = await requestJson(404, '/unknown-route?token=private', owner);
  expect(body).toMatchObject({ statusCode: 404, message: 'api.commonErrorNotFound' });
  expect(JSON.stringify(body)).not.toContain('private');
});

it('rate limits auth endpoints without throttling authenticated resource routes', async () => {
  const { editor, requestJson, expectRequest } = team;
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

describe('session security', () => {
  it('rejects stale sign-ins and sessions for inactive accounts', async () => {
    const { prisma, authService, usersService, expectRequest, createAuthorizedAccount } = team;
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
    const { serverOwner, authService, expectRequest } = team;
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
    const { prisma, serverOwner, authService, jwtService, request, requestJson, expectRequest } = team;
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
    expect(stored.tokenHash).toBe(sha256(first.refreshToken));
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
    expect(rotated.tokenHash).toBe(sha256(refreshed.refreshToken));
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
    const { authService, request, expectRequest } = team;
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
    const { authService, jwtService, expectRequest } = team;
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
    const { prisma, authService, jwtService, expectRequest } = team;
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
