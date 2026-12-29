import { transferChunkSize, type TransferEntry, type TransferSnapshot } from '@repo/shared/common';
import fs from 'node:fs';
import { basename, join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import {
  type CoreFixture,
  startCore,
  expectJson,
  expectStatus,
  httpRequest,
  setupTransfer,
  type TransferFixture,
} from '../fixtures/core';
import { purgeExpiredTransfers } from '#build/common/transfer-staging';

let fixture: CoreFixture;
let team: TransferFixture;
let post: TransferFixture['post'];
let source: string;
let dest: string;
const shelfId = 'from';
const target = 'to';

beforeAll(async () => {
  fixture = await startCore();
  team = await setupTransfer(fixture, 'files', [shelfId, target]);
  post = team.post;
  source = join(fixture.tempDir, 'files', shelfId);
  dest = join(fixture.tempDir, 'files', target);
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(dest, { recursive: true });
}, 120_000);

const start = (name: string, action = 'move') => post('start', { action, shelfId: target, name, newPath: '' });

async function begin(fileUri: string, action = 'move') {
  const { id, publicKey } = await start(fileUri, action);
  const request = { id, publicKey, action, shelfId, fileUri };
  const snapshot: TransferSnapshot = await post('snapshot', request);
  const { ticket, digest, challenge } = snapshot;
  const commit = { id, digest, challenge };
  const prepare = (entry: TransferEntry) => post('prepare', { id, ...entry });
  const relay = () =>
    team.relay(id, snapshot.entries, (path, offset) => ({
      action,
      shelfId,
      fileUri: [fileUri, path].filter(Boolean).join('/'),
      offset,
    }));
  return { id, commit, relay, prepare, ticket, request, entries: snapshot.entries };
}

it('refuses to start work on an identical replacement that arrived while an item was queued', async () => {
  const fileUri = 'queued';
  fs.writeFileSync(join(source, fileUri), 'same');
  const { version } = (
    await expectJson(
      201,
      httpRequest(team.url + '/files/all', {
        token: team.token,
        method: 'POST',
        body: { items: [{ shelfId }] },
      })
    )
  ).find((entry: { uri: string }) => entry.uri === fileUri);
  expect(version).toMatch(/^[a-f0-9]{64}$/);
  const { id, publicKey } = await start(fileUri);
  const request = { id, publicKey, action: 'move', shelfId, fileUri, version };
  await post('snapshot', request);
  fs.renameSync(join(source, fileUri), join(source, 'queued-old'));
  fs.writeFileSync(join(source, fileUri), 'same');
  await post('snapshot', request, 409);
  await post('local', { id, fileUri, version, shelfId }, 409);
  expect(fs.readFileSync(join(source, fileUri), 'utf8')).toBe('same');
});

it('resumes chunks, verifies nested folders and replays lost publication and Trash replies exactly once', async () => {
  const dir = join(source, 'tree');
  fs.mkdirSync(join(dir, 'child', 'empty'), { recursive: true });
  fs.writeFileSync(join(dir, 'zero'), '');
  const content = Buffer.alloc(transferChunkSize + 99, 127);
  fs.writeFileSync(join(dir, 'child', 'a + b'), content);
  fs.writeFileSync(join(dest, 'tree'), 'existing');
  const before = fs.readdirSync(dest);
  const job = await begin('tree');
  await job.prepare(job.entries[0]);
  await post('commit', job.commit, 409);
  expect(fs.readdirSync(dest)).toEqual(before);
  await job.prepare(job.entries[1]);
  const file = job.entries.find((e) => e.size)!;
  await job.prepare(file);
  await team.write(job.id, file.path, 0, content.slice(0, 3));
  await team.write(job.id, file.path, 0, 'old', 409);
  expect(await job.prepare(file)).toEqual({ offset: 3 });
  await job.relay();
  expect(await post('commit', job.commit, 409)).toMatchObject({ message: 'api.filesUploadCollision' });
  expect(fs.readdirSync(dest)).toEqual(before);
  const receipt = await post('commit', { ...job.commit, conflict: 'rename' });
  expect(receipt.filePath).toBe('tree (1)');
  expect(await post('commit', job.commit)).toEqual(receipt);
  expect(fs.readFileSync(join(dest, 'tree'), 'utf8')).toBe('existing');
  expect(fs.readFileSync(join(dest, 'tree (1)', file.path)).equals(content)).toBe(true);
  expect(fs.readdirSync(join(dest, 'tree (1)', 'child', 'empty'))).toEqual([]);
  expect(fs.statSync(join(dest, 'tree (1)', 'zero')).size).toBe(0);
  await post('complete', { ticket: job.ticket, signature: 'A'.repeat(86) }, 409);
  const cleanup = { ticket: job.ticket, signature: receipt.signature };
  await team.access(shelfId, 'read');
  await post('complete', cleanup, 403);
  expect(fs.existsSync(dir)).toBe(true);
  await team.access(shelfId, 'edit');
  // Simulate process loss after creating the Trash row and before the rename.
  await fixture.prisma.trashedFile.create({
    data: { id: job.commit.challenge, originalPath: 'tree', isDirectory: true, shelfId, deletedBy: team.userId },
  });
  await post('complete', cleanup);
  expect(fs.existsSync(dir)).toBe(false);
  fs.writeFileSync(dir, 'replacement');
  await post('complete', cleanup);
  expect(fs.readFileSync(dir, 'utf8')).toBe('replacement');
  expect(await fixture.prisma.trashedFile.count({ where: { shelfId, originalPath: 'tree' } })).toBe(1);
  expect(
    fs.readFileSync(join(fixture.tempDir, 'files', '_trash', shelfId, job.commit.challenge, file.path)).equals(content)
  ).toBe(true);
});

it('refuses changed descendants and refuses a damaged destination on cleanup retry', async () => {
  const dir = join(source, 'changes');
  fs.mkdirSync(dir);
  fs.writeFileSync(join(dir, 'inner'), 'old');
  const job = await begin('changes');
  await job.relay();
  const { signature } = await post('commit', job.commit);
  fs.writeFileSync(join(dir, 'inner'), 'new');
  await post('complete', { ticket: job.ticket, signature }, 409);
  expect(fs.readFileSync(join(dir, 'inner'), 'utf8')).toBe('new');
  fs.writeFileSync(join(dest, 'changes', 'inner'), 'bad');
  await post('commit', job.commit, 409);
  await post('prepare', { id: job.id, ...job.entries[0] }, 409);
  expect(fs.existsSync(join(dest, 'changes (1)'))).toBe(false);
});

it('allows a read-only copy, enforces owner, destination access and limits, and repairs corrupt staging', async () => {
  fs.writeFileSync(join(source, 'readonly'), 'valid');
  await team.access(shelfId, 'read');
  const job = await begin('readonly', 'copy');
  expect(job.ticket).toBeUndefined();
  await post('snapshot', { ...job.request, action: 'move' }, 403);
  await post('read', { shelfId, fileUri: 'readonly', action: 'move', offset: 0 }, 403);
  const entry = { ...job.entries[0], id: job.id };
  await post('prepare', entry, 403, 'files', team.owner);
  await post('prepare', { ...entry, path: '../escape' }, 400);
  await post('prepare', { ...entry, size: 2 ** 40 }, 413);
  await post('prepare', entry);
  await team.write(job.id, '', 0, 'wrong');
  await post('commit', job.commit, 409);
  expect(fs.existsSync(join(dest, 'readonly'))).toBe(false);
  await job.relay();
  await team.access(target, 'read');
  await post('commit', job.commit, 403);
  await team.access(target, 'edit');
  await post('commit', job.commit);
  expect(fs.readFileSync(join(dest, 'readonly'), 'utf8')).toBe('valid');
  expect(fs.readFileSync(join(source, 'readonly'), 'utf8')).toBe('valid');
  await team.access(shelfId, 'edit');
});

it('rejects replace for regular files even when requested directly for remote or mixed local work', async () => {
  const fileUri = 'collision.txt';
  fs.writeFileSync(join(source, fileUri), 'incoming');
  const job = await begin(fileUri);
  await job.relay();
  fs.writeFileSync(join(dest, fileUri), 'late arrival');
  await post('commit', { ...job.commit, conflict: 'replace' }, 400);
  await post('local', { id: job.id, shelfId, fileUri, conflict: 'replace' }, 400);
  await post('commit', job.commit, 409);
  expect(fs.readFileSync(join(dest, fileUri), 'utf8')).toBe('late arrival');
  expect(fs.readFileSync(join(source, fileUri), 'utf8')).toBe('incoming');
  expect(fs.existsSync(join(dest, 'collision (1).txt'))).toBe(false);
});

it('keeps mixed-batch local work on the server and replays the original numbered result', async () => {
  fs.writeFileSync(join(source, 'local'), 'local');
  fs.writeFileSync(join(dest, 'local'), 'existing');
  const { id } = await start('local');
  const request = { id, shelfId, fileUri: 'local' };
  expect(await post('local', request, 409)).toMatchObject({ message: 'api.filesUploadCollision' });
  expect(fs.readFileSync(join(source, 'local'), 'utf8')).toBe('local');
  expect((await post('local', { ...request, conflict: 'rename' })).filePath).toBe('local (1)');
  expect((await post('local', request)).filePath).toBe('local (1)');
  expect(fs.readFileSync(join(dest, 'local'), 'utf8')).toBe('existing');
  expect(fs.existsSync(join(source, 'local'))).toBe(false);
  expect(fs.existsSync(join(dest, 'local (2)'))).toBe(false);
  expect(await fixture.prisma.trashedFile.count({ where: { originalPath: 'local' } })).toBe(0);
});

it('allows a new collision choice when a competing writer wins the final local rename', async () => {
  const fileUri = 'racing.txt';
  fs.writeFileSync(join(source, fileUri), 'original');
  const { id } = await start(fileUri);
  const request = { id, shelfId, fileUri };
  const rename = fs.renameSync;
  using record = vi.spyOn(fs, 'renameSync');
  record.mockImplementationOnce((from, to) => {
    rename(from, to);
    if (basename(String(to)) === 'publication') fs.writeFileSync(join(dest, fileUri), 'competing');
  });
  expect(await post('local', request, 409)).toMatchObject({ message: 'api.filesUploadCollision' });
  expect(fs.readFileSync(join(source, fileUri), 'utf8')).toBe('original');
  const result = await post('local', { ...request, conflict: 'rename' });
  expect(result.filePath).toBe('racing (1).txt');
  expect(fs.readFileSync(join(dest, fileUri), 'utf8')).toBe('competing');
  expect(fs.readFileSync(join(dest, result.filePath), 'utf8')).toBe('original');
  expect((await post('local', request)).filePath).toBe(result.filePath);
});

it('recovers a recorded but unpublished item after a competing writer takes its name', async () => {
  fs.writeFileSync(join(source, 'interrupted'), 'original');
  const job = await begin('interrupted', 'copy');
  await job.relay();
  const rename = fs.renameSync;
  using record = vi.spyOn(fs, 'renameSync');
  record.mockImplementationOnce((from, to) => {
    rename(from, to);
    throw new Error('simulated stop after recording the publication');
  });
  await post('commit', job.commit, 500);
  expect(fs.existsSync(join(dest, 'interrupted'))).toBe(false);
  fs.writeFileSync(join(dest, 'interrupted'), 'competing');
  expect(await post('commit', job.commit, 409)).toMatchObject({ message: 'api.filesUploadCollision' });
  const retry = await post('commit', { ...job.commit, conflict: 'rename' });
  expect(retry.filePath).toBe('interrupted (1)');
  expect(fs.readFileSync(join(dest, 'interrupted'), 'utf8')).toBe('competing');
  expect(fs.readFileSync(join(dest, retry.filePath), 'utf8')).toBe('original');
  expect(fs.readFileSync(join(source, 'interrupted'), 'utf8')).toBe('original');
});

it('reserves the source against concurrent edits and rechecks access after hashing it', async () => {
  const dir = join(source, 'reserved');
  fs.mkdirSync(dir);
  fs.writeFileSync(join(dir, 'child'), 'data');
  const job = await begin('reserved');
  await job.relay();
  const { signature } = await post('commit', job.commit);
  const opendir = fs.promises.opendir;
  using scan = vi.spyOn(fs.promises, 'opendir');
  scan.mockImplementationOnce(async (...args) => {
    await expectStatus(
      409,
      httpRequest(team.url + '/files/folder', {
        token: team.owner,
        method: 'POST',
        body: { shelfId, newPath: 'reserved', name: 'late' },
      })
    );
    await team.access(shelfId, 'read');
    return opendir(...args);
  });
  try {
    await post('complete', { ticket: job.ticket, signature }, 403);
  } finally {
    await team.access(shelfId, 'edit');
  }
  expect(fs.readdirSync(dir)).toEqual(['child']);
  expect(await fixture.prisma.trashedFile.findUnique({ where: { id: job.commit.challenge } })).toBeNull();
});

it('cleans abandoned private staging without touching active sessions, ordinary uploads or published files', async () => {
  const uploads = join(fixture.tempDir, 'files', '_uploads');
  fs.writeFileSync(join(source, 'abandoned'), 'valid');
  const abandoned = await begin('abandoned', 'copy');
  await abandoned.relay();
  const open = await start('active');
  const ordinary = join(uploads, 'unrelated-upload');
  fs.writeFileSync(ordinary, 'other');
  const old = join(uploads, 'transfer-' + abandoned.id);
  fs.utimesSync(join(old, 'target'), 1, 1);
  await purgeExpiredTransfers();
  expect(fs.existsSync(old)).toBe(false);
  expect(fs.existsSync(join(uploads, 'transfer-' + open.id))).toBe(true);
  expect(fs.readFileSync(ordinary, 'utf8')).toBe('other');
  expect(fs.readFileSync(join(source, 'abandoned'), 'utf8')).toBe('valid');
});
