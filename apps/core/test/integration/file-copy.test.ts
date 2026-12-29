import fs from 'node:fs';
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { expectJson, expectStatus } from '../fixtures/core';
import { type SharedShelf, startSharedShelf, fileTransfers } from '../fixtures/shared-shelf';

let team: SharedShelf;

beforeAll(async () => {
  team = await startSharedShelf();
}, 120_000);

it('copies and moves between shelves without merging or replacing, updating both cached totals', async () => {
  const { tempDir, editor, requestJson, expectRequest } = team;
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
  const { tempDir, editor, reader, expectRequest } = team;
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
  const { tempDir, editor, reader, requestJson, expectRequest } = team;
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
  const { tempDir, owner, editor, reader, request, requestJson, uploadFile } = team;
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
  const { tempDir, editor, expectRequest } = team;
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
  const { tempDir, owner, editor, expectRequest, uploadFile } = team;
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
  const { prisma, tempDir, owner, editor, expectRequest } = team;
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
  const { tempDir, editor, expectRequest } = team;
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
  for (const name of ['report.txt', 'report (1).txt', 'a']) expect(await readFile(join(root, name), 'utf8')).toBe(name);
  await expect(lstat(join(root, 'b'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects root, self and descendant destinations before creating directories', async () => {
  const { tempDir, editor, expectRequest } = team;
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

it('does not merge a copied folder into an existing suffix containing an outside symlink', async () => {
  const { tempDir, owner, expectRequest } = team;
  const shelfId = 'shared-shelf';
  const shelfRoot = join(tempDir, 'files', shelfId);
  const outside = join(tempDir, 'copy-outside');
  await mkdir(join(shelfRoot, 'copy-source', 'nested'), { recursive: true });
  await mkdir(join(shelfRoot, 'collision'));
  await mkdir(join(shelfRoot, 'collision (1)'));
  await mkdir(outside);
  await writeFile(join(shelfRoot, 'copy-source', 'nested', 'file.txt'), 'shelf data');
  await writeFile(join(outside, 'file.txt'), 'outside data');
  await symlink(outside, join(shelfRoot, 'collision (1)', 'nested'), process.platform === 'win32' ? 'junction' : 'dir');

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
