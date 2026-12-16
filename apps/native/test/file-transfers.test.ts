import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/_client';
import { insideSelection, moveProblem, transferItems, transferSource } from '../src/utils/file-transfers';

const folder = { serverId: 'home', groupId: 'family', name: 'work', uri: 'work', isDirectory: true };
const file = { ...folder, name: 'file.txt', uri: 'file.txt', isDirectory: false };

it('validates the entire drop against exact writable identities and path boundaries', () => {
  const target = { serverId: 'home', groupId: 'family', path: 'workshop', writable: true };
  expect(moveProblem([folder, file], target)).toBeUndefined();
  expect(moveProblem([folder, file], { ...target, path: '' })).toBe('files.sameDirectory');
  expect(moveProblem([folder, file], { ...target, path: 'work' })).toBe('files.insideSelection');
  expect(moveProblem([file, folder], { ...target, path: 'work/a' })).toBe('files.insideSelection');
  expect(moveProblem([file], { ...target, writable: false })).toBe('files.readOnlyDestination');
  expect(moveProblem([file], { ...target, serverId: 'away' })).toBe('files.crossServer');
  expect(moveProblem([file], { ...target, groupId: 'other' })).toBe('files.crossGroup');
  expect(moveProblem([file, { ...folder, groupId: 'other' }], target)).toBe('files.oneGroup');
});

it('limits the destination to one source and excludes the selected subtree', () => {
  expect(transferSource([folder, file])).toEqual(folder);
  expect(transferSource([folder, { ...file, groupId: 'other' }])).toBe('files.oneGroup');
  expect(transferSource([folder, { ...file, serverId: 'other' }])).toBe('files.oneServer');
  expect(insideSelection([folder, file], 'work')).toBe(true);
  expect(insideSelection([folder, file], 'work/child')).toBe(true);
  expect(insideSelection([folder, file], 'workshop')).toBe(false);
});

it('keeps the failed item and the actual numbered destination in a single report', async () => {
  const error = new Error('offline');
  const result = await transferItems(
    [folder, file],
    'target',
    async (request) => {
      expect(request.groupId).toBe('family');
      if (request.fileUri === 'work') throw error;
      return { fileUri: request.fileUri, filePath: request.newPath + '/file (2).txt', message: 'api.filesCopySuccess' };
    },
    vi.fn()
  );
  expect(result).toMatchObject({
    succeeded: 1,
    failed: 1,
    outcomes: [
      { fileUri: 'work', error },
      { fileUri: 'file.txt', filePath: 'target/file (2).txt' },
    ],
  });
});

it('waits for each collision choice, skips without retrying and stops the batch on cancel', async () => {
  const collision = new ApiError(409, 'Conflict', '{"statusCode":409,"message":"api.filesUploadCollision"}');
  const choices = ['rename', 'replace', 'skip', 'cancel'] as const;
  const items = ['first', 'second', 'third', 'fourth', 'last'].map((name) => ({ ...file, name, uri: name }));
  const send = vi.fn(async ({ fileUri, conflict }: { fileUri: string; conflict?: string }) => {
    if (!conflict) throw collision;
    return { fileUri, filePath: 'dest/' + fileUri, message: 'api.filesMoveSuccess' as const };
  });
  let index = 0;
  const result = await transferItems(items, 'dest', send, async () => choices[index++]);
  expect(send.mock.calls.map(([request]) => [request.fileUri, request.conflict])).toEqual([
    ['first', undefined],
    ['first', 'rename'],
    ['second', undefined],
    ['second', 'replace'],
    ['third', undefined],
    ['fourth', undefined],
  ]);
  expect(result).toMatchObject({ succeeded: 2, skipped: 1, failed: 0 });
});
