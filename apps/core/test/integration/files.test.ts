import type { AuthResponse as Account, FileEntryResponse } from '@repo/shared/server';
import { hash } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { unzipSync, strFromU8 } from 'fflate';
import { expect, it, vi } from 'vitest';
import { expectJson, expectStatus, uploadForm } from '../fixtures/core';
import { team, fileTransfers } from '../fixtures/shared-shelf';

const previewOrigin = 'https://viewer.example';
vi.stubEnv('CORS_ORIGINS', previewOrigin);

const viewerRange = (status: number, query: URLSearchParams, range: string) =>
  team.expectRequest(status, '/files/download?' + query, undefined, 'GET', undefined, { Range: 'bytes=' + range });

it('scopes file search to selected readable shelves before limiting results', async () => {
  const { tempDir, owner, reader, requestJson, expectRequest } = team;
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
  const { tempDir, owner, reader, shelfAdmin, outsider, request, requestJson, expectRequest, uploadFile } = team;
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
  const { tempDir, reader, expectRequest, fileViewerQuery } = team;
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
  const {
    prisma,
    tempDir,
    owner,
    reader,
    outsider,
    jwtService,
    requestJson,
    expectRequest,
    fileViewerQuery,
    createGalleryMedia,
  } = team;
  const { id: linkedMediaId } = await createGalleryMedia('linked-media', { capturedAt: new Date() });
  const shelfId = 'shared-shelf';
  const fileUri = 'viewer-sample.txt';
  await writeFile(join(tempDir, 'files', shelfId, fileUri), '0123456789');

  const query = new URLSearchParams({ shelfId, fileUri });
  expect(await requestJson(200, `/files/info?${query}`, reader)).toMatchObject({
    mimeType: 'text/plain',
    name: fileUri,
    size: 10,
  });

  const full = await expectRequest(200, `/files/download?${query}`, reader, 'GET', undefined, {
    Origin: previewOrigin,
  });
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
  const { tempDir, expectRequest, fileViewerQuery } = team;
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

it('keeps files and folders private in Trash and restores collisions without overwriting', async () => {
  const { prisma, tempDir, editor, reader, outsider, requestJson, expectRequest } = team;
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
  const { prisma, tempDir, editor, reader, outsider, requestJson, expectRequest, fileViewerQuery } = team;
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

it('rejects traversal, absolute paths, and invalid shelf IDs across file operations', async () => {
  const { tempDir, owner, request, expectRequest } = team;
  await writeFile(join(tempDir, 'sentinel.txt'), 'private test data');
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

it('validates uploads and handles rename, replace, and skip collisions without leaking paths', async () => {
  const { tempDir, serverOwner, owner, requestJson, expectRequest, uploadFile } = team;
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
  const { tempDir, owner, uploadFile } = team;
  const fields = { shelfId: 'shared-shelf', newPath: '', unexpected: 'invalid' };
  await expectStatus(400, uploadFile(owner, fields, 'invalid.txt', 'private'));
  await expectStatus(
    400,
    uploadFile(owner, { ...fields, name: 'invalid', conflict: 'skip' }, 'invalid.txt', 'private')
  );
  expect(await readdir(join(tempDir, 'files', '_uploads'))).toEqual([]);
});

it('lets an editor create, read, move, copy and remove files using relative paths', async () => {
  const { tempDir, owner, editor, requestJson, expectRequest, uploadFile } = team;
  const shelfId = 'shared-shelf';
  expect(await requestJson(201, '/files/folder', editor, 'POST', { shelfId, newPath: '', name: 'work' })).toMatchObject(
    { folderDir: 'work' }
  );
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
  const { tempDir, owner, request, requestJson, expectRequest } = team;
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
  expect(await info.json()).toMatchObject({ md5: hash('md5', 'abc') });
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
  const { tempDir, reader, outsider, expectRequest } = team;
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

it('streams large ZIP members through native CRC32 with the correct cumulative checksum', async () => {
  const { tempDir, reader, expectRequest } = team;
  const shelfId = 'shared-shelf';
  const name = 'multi-chunk.bin';
  const file = join(tempDir, 'files', shelfId, name);
  const contents = Buffer.alloc(512 * 1024 + 13, 'archive payload');
  const expected = zlib.crc32(contents);
  await writeFile(file, contents);
  try {
    using checksum = vi.spyOn(zlib, 'crc32');
    const response = await expectRequest(200, '/files/archive', reader, 'POST', {
      shelfId,
      source: 'files',
      items: [name],
    });
    const zip = Buffer.from(await response.arrayBuffer());
    // The single member's descriptor and central directory both record the checksum.
    const central = zip.readUInt32LE(zip.length - 6);
    expect(zip.readUInt32LE(central + 16)).toBe(expected);
    expect(zip.readUInt32LE(central - 12)).toBe(expected);
    expect(
      checksum.mock.calls.reduce(
        (sum, [bytes]) => sum + (typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength),
        0
      )
    ).toBe(contents.length);
  } finally {
    await rm(file);
  }
});

it('skips all symlinks in listings and search, and rejects reading or writing through them', async () => {
  const { tempDir, owner, reader, request, requestJson, expectRequest } = team;
  const shelfId = 'shared-shelf';
  const shelfRoot = join(tempDir, 'files', shelfId);
  const outside = join(tempDir, 'outside');
  const inside = join(shelfRoot, 'inside-target');
  await writeFile(join(shelfRoot, 'symlink-source.txt'), 'shelf data');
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
      fileUri: 'symlink-source.txt',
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

it('refuses hard-linked files in downloads, metadata, copies and searches', async () => {
  const { tempDir, editor, requestJson, expectRequest } = team;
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
