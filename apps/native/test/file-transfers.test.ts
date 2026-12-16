import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/_client';
import { insideSelection, moveProblem, transferItems, transferSource } from '../src/utils/file-transfers';
import { crossesGroups, groupLabel } from '../src/utils/group-transfers';

const folder = { serverId: 'home', groupId: 'family', name: 'work', uri: 'work', isDirectory: true };
const file = { ...folder, name: 'file.txt', uri: 'file.txt', isDirectory: false };
const target = { serverId: 'home', groupId: 'family', path: 'workshop', writable: true };

it('validates the entire drop against exact writable identities and path boundaries', () => {
  expect(moveProblem([folder, file], target)).toBeUndefined();
  expect(moveProblem([folder, file], { ...target, path: '' })).toBe('files.sameDirectory');
  expect(moveProblem([folder, file], { ...target, path: 'work' })).toBe('files.insideSelection');
  expect(moveProblem([file, folder], { ...target, path: 'work/a' })).toBe('files.insideSelection');
  expect(moveProblem([file], { ...target, writable: false })).toBe('files.readOnlyDestination');
  expect(moveProblem([file], { ...target, serverId: 'away' })).toBe('files.crossServer');
  expect(moveProblem([file], { ...target, groupId: 'other', path: '' })).toBeUndefined();
  expect(moveProblem([file, { ...folder, groupId: 'other' }], { ...target, path: 'work' })).toBeUndefined();
  expect(moveProblem([file, { ...folder, groupId: 'other' }], { ...target, groupId: 'other', path: 'work' })).toBe(
    'files.insideSelection'
  );
});

it('allows mixed groups on one server and excludes only the selected subtree in its own group', () => {
  expect(transferSource([folder, file])).toEqual(folder);
  expect(transferSource([folder, { ...file, groupId: 'other' }])).toEqual(folder);
  expect(transferSource([folder, { ...file, serverId: 'other' }])).toBe('files.oneServer');
  expect(insideSelection([folder, file], { ...target, path: 'work' })).toBe(true);
  expect(insideSelection([folder, file], { ...target, path: 'work/child' })).toBe(true);
  expect(insideSelection([folder, file], target)).toBe(false);
  expect(insideSelection([folder, file], { ...target, path: 'work/child', groupId: 'other' })).toBe(false);
  expect(crossesGroups([folder, file], target)).toBe(false);
  expect(crossesGroups([folder, { ...file, groupId: 'other' }], target)).toBe(true);
  const groups = ['one', 'two'].map((id) => ({ serverId: 'home', id, name: 'Shared' }));
  expect(groupLabel(groups[0], groups)).toBe('Shared (one)');
});

it('keeps identical Home paths distinct, skipping only moves already at the destination', async () => {
  const items = [file, { ...file, groupId: 'other' }, { ...file, groupId: 'third' }];
  const home = { ...target, path: '' };
  const resolve = vi.fn();
  const error = new Error('unavailable');
  const send = vi.fn(async ({ groupId, fileUri, destinationGroupId, conflict }) => {
    expect(destinationGroupId).toBe('family');
    expect(conflict).toBe('rename');
    if (groupId === 'other') throw error;
    return { fileUri, groupId, destinationGroupId, filePath: 'file (1).txt', message: 'api.filesMoveSuccess' as const };
  });
  const result = await transferItems(items, home, 'move', send, resolve);
  expect(result).toMatchObject({
    succeeded: 1,
    failed: 1,
    skipped: 1,
    outcomes: [
      { groupId: 'family', fileUri: file.uri, skipped: true },
      { groupId: 'other', fileUri: file.uri, error },
      { groupId: 'third', fileUri: file.uri, filePath: 'file (1).txt' },
    ],
  });
  expect(send).toHaveBeenCalledTimes(2);
  const copied = await transferItems(items, home, 'copy', send, resolve);
  expect(copied).toMatchObject({ succeeded: 2, failed: 1, skipped: 0 });
  expect(send).toHaveBeenCalledTimes(5);
  expect(resolve).not.toHaveBeenCalled();
});

it('keeps the failed item and the actual numbered destination in a single report', async () => {
  const error = new Error('offline');
  const result = await transferItems(
    [folder, file],
    { ...target, path: 'target' },
    'copy',
    async (request) => {
      expect(request.groupId).toBe('family');
      if (request.fileUri === 'work') throw error;
      return {
        groupId: request.groupId,
        destinationGroupId: 'family',
        fileUri: request.fileUri,
        filePath: request.newPath + '/file (2).txt',
        message: 'api.filesCopySuccess',
      };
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
    return {
      groupId: 'family',
      destinationGroupId: 'family',
      fileUri,
      filePath: 'dest/' + fileUri,
      message: 'api.filesMoveSuccess' as const,
    };
  });
  let index = 0;
  const result = await transferItems(items, { ...target, path: 'dest' }, 'move', send, async () => choices[index++]);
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
