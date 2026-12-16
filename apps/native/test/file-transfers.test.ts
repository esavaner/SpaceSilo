import { expect, it } from 'vitest';
import { insideSelection, transferItems, transferSource } from '../src/utils/file-transfers';

const folder = { serverId: 'home', groupId: 'family', name: 'work', uri: 'work', isDirectory: true };
const file = { ...folder, name: 'file.txt', uri: 'file.txt', isDirectory: false };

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
  const result = await transferItems([folder, file], 'target', async (request) => {
    expect(request.groupId).toBe('family');
    if (request.fileUri === 'work') throw error;
    return { fileUri: request.fileUri, filePath: request.newPath + '/file (2).txt', message: 'api.filesCopySuccess' };
  });
  expect(result).toMatchObject({
    succeeded: 1,
    failed: 1,
    outcomes: [
      { fileUri: 'work', error },
      { fileUri: 'file.txt', filePath: 'target/file (2).txt' },
    ],
  });
});
