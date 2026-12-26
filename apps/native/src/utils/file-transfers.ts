import type { MoveOrCopyFileRequest, TransferAction, UploadConflict } from '@repo/shared/common';
import { ApiError } from '../api/_client';
import { fileParentPath, type FileListItem } from './file-pages';
import { crossesShelves, sameShelf, type ShelfLocation } from './shelf-transfers';

type Item = Pick<FileListItem, 'name' | 'uri' | 'isDirectory' | 'serverId' | 'shelfId'>;

type Destination = ShelfLocation & { path: string };

export function insideSelection(items: Item[], target: Destination) {
  return items.some(
    (item) =>
      item.isDirectory &&
      sameShelf(item, target) &&
      (target.path === item.uri || target.path.startsWith(item.uri + '/'))
  );
}

export function alreadyHere(item: ShelfLocation & { uri: string }, target: Destination) {
  return sameShelf(item, target) && fileParentPath(item.uri) === target.path;
}

export type MoveTarget = Destination & {
  label?: string;
  writable: boolean;
};

export function moveProblem(items: Item[], target: MoveTarget) {
  if (!items.length) return 'files.destinationUnavailable';
  if (!target.writable) return 'files.readOnlyDestination';
  if (insideSelection(items, target)) return 'files.insideSelection';
  if (items.every((item) => alreadyHere(item, target))) return 'files.sameDirectory';
}

export function isFileCollision(error: unknown) {
  return (
    error instanceof ApiError && error.status === 409 && error.responseBody?.message === 'api.filesUploadCollision'
  );
}

export async function transferItems(
  items: Item[],
  target: Destination,
  action: TransferAction,
  send: (request: MoveOrCopyFileRequest) => Promise<unknown>,
  resolve: (item: Item) => Promise<UploadConflict | 'cancel' | undefined>
) {
  const acrossShelves = crossesShelves(items, target);
  let succeeded = 0;
  let skipped = 0;
  let failed = 0;
  let firstError: unknown;
  for (const item of items) {
    const { uri: fileUri, name, shelfId } = item;
    if (action === 'move' && alreadyHere(item, target)) {
      skipped++;
      continue;
    }
    const request: MoveOrCopyFileRequest = {
      shelfId,
      fileUri,
      name,
      newPath: target.path,
      destinationShelfId: target.shelfId,
      conflict: acrossShelves ? 'rename' : undefined,
    };
    try {
      try {
        await send(request);
      } catch (error) {
        if (acrossShelves || !isFileCollision(error)) throw error;
        const conflict = await resolve(item);
        if (conflict === 'cancel') break;
        if (conflict === 'skip') {
          skipped++;
          continue;
        }
        await send({ ...request, conflict });
      }
      succeeded++;
    } catch (error) {
      if (!failed) firstError = error;
      failed++;
    }
  }
  return { succeeded, skipped, failed, firstError };
}
