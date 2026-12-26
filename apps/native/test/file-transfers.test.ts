import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/_client';
import { insideSelection, moveProblem, transferItems } from '../src/utils/file-transfers';
import { crossesShelves, shelfLabel } from '../src/utils/shelf-transfers';

const folder = { serverId: 'home', shelfId: 'family', name: 'work', uri: 'work', isDirectory: true };
const file = { ...folder, name: 'file.txt', uri: 'file.txt', isDirectory: false };
const target = { serverId: 'home', shelfId: 'family', path: 'workshop', writable: true };

it('validates the entire drop against exact writable identities and path boundaries', () => {
  expect(moveProblem([folder, file], target)).toBeUndefined();
  expect(moveProblem([folder, file], { ...target, path: '' })).toBe('files.sameDirectory');
  expect(moveProblem([folder, file], { ...target, path: 'work' })).toBe('files.insideSelection');
  expect(moveProblem([file, folder], { ...target, path: 'work/a' })).toBe('files.insideSelection');
  expect(moveProblem([file], { ...target, writable: false })).toBe('files.readOnlyDestination');
  expect(moveProblem([file], { ...target, serverId: 'away' })).toBeUndefined();
  expect(moveProblem([file], { ...target, shelfId: 'other', path: '' })).toBeUndefined();
  expect(moveProblem([file, { ...folder, shelfId: 'other' }], { ...target, path: 'work' })).toBeUndefined();
  expect(moveProblem([file, { ...folder, shelfId: 'other' }], { ...target, shelfId: 'other', path: 'work' })).toBe(
    'files.insideSelection'
  );
});

it('allows mixed servers and excludes only the selected subtree in its own shelf', () => {
  expect(moveProblem([folder, { ...file, serverId: 'other' }], target)).toBeUndefined();
  expect(moveProblem([folder], { ...target, serverId: 'away', path: 'work' })).toBeUndefined();
  expect(insideSelection([folder, file], { ...target, path: 'work' })).toBe(true);
  expect(insideSelection([folder, file], { ...target, path: 'work/child' })).toBe(true);
  expect(insideSelection([folder, file], target)).toBe(false);
  expect(insideSelection([folder, file], { ...target, path: 'work/child', shelfId: 'other' })).toBe(false);
  expect(crossesShelves([folder, file], target)).toBe(false);
  expect(crossesShelves([folder, { ...file, shelfId: 'other' }], target)).toBe(true);
  const shelves = ['one', 'two'].map((id) => ({ serverId: 'home', id, name: 'Shared' }));
  expect(shelfLabel(shelves[0], shelves)).toBe('Shared (one)');
});

it('keeps identical Home paths distinct, skipping only moves already at the destination', async () => {
  const items = [file, { ...file, shelfId: 'other' }, { ...file, shelfId: 'third' }];
  const home = { ...target, path: '' };
  const resolve = vi.fn();
  const error = new Error('unavailable');
  const send = vi.fn(async ({ shelfId }) => {
    if (shelfId === 'other') throw error;
  });
  const result = await transferItems(items, home, 'move', send, resolve);
  expect(result).toEqual({ succeeded: 1, failed: 1, skipped: 1, firstError: error });
  expect(send.mock.calls.map(([request]) => request)).toMatchObject([
    { shelfId: 'other', fileUri: file.uri, destinationShelfId: 'family', conflict: 'rename' },
    { shelfId: 'third', fileUri: file.uri, destinationShelfId: 'family', conflict: 'rename' },
  ]);
  const copied = await transferItems(items, home, 'copy', send, resolve);
  expect(copied).toMatchObject({ succeeded: 2, failed: 1, skipped: 0 });
  expect(send).toHaveBeenCalledTimes(5);
  expect(resolve).not.toHaveBeenCalled();
});

it('reports the first failure even when subsequent requests also fail', async () => {
  const offline = new Error('offline');
  const send = vi.fn().mockRejectedValueOnce(offline).mockRejectedValue(new Error('timeout'));
  const result = await transferItems([folder, file], target, 'copy', send, vi.fn());
  expect(result).toMatchObject({ failed: 2, firstError: offline });
});

it('waits for each collision choice, skips without retrying and stops the batch on cancel', async () => {
  const collision = new ApiError(409, '{"statusCode":409,"message":"api.filesUploadCollision"}');
  const choices = ['rename', 'replace', 'skip', 'cancel'] as const;
  const items = ['first', 'second', 'third', 'fourth', 'last'].map((name) => ({ ...file, name, uri: name }));
  const send = vi.fn(async ({ conflict }: { fileUri: string; conflict?: string }) => {
    if (!conflict) throw collision;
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
