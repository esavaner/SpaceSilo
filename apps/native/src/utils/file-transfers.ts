import type { MoveOrCopyFileRequest, TransferAction, UploadConflict } from '@repo/shared/common';
import { ApiError } from '../api/_client';
import { fileParentPath, type FileListItem } from './file-pages';
import { crossesGroups, sameGroup, type GroupLocation } from './group-transfers';

type Item = Pick<FileListItem, 'name' | 'uri' | 'isDirectory' | 'serverId' | 'groupId'>;

type Destination = GroupLocation & { path: string };

export function insideSelection(items: Item[], target: Destination) {
  return items.some(
    (item) =>
      item.isDirectory &&
      sameGroup(item, target) &&
      (target.path === item.uri || target.path.startsWith(item.uri + '/'))
  );
}

export function alreadyHere(item: GroupLocation & { uri: string }, target: Destination) {
  return sameGroup(item, target) && fileParentPath(item.uri) === target.path;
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
  const acrossGroups = crossesGroups(items, target);
  let succeeded = 0;
  let skipped = 0;
  let failed = 0;
  let firstError: unknown;
  for (const item of items) {
    const { uri: fileUri, name, groupId } = item;
    if (action === 'move' && alreadyHere(item, target)) {
      skipped++;
      continue;
    }
    const request: MoveOrCopyFileRequest = {
      groupId,
      fileUri,
      name,
      newPath: target.path,
      destinationGroupId: target.groupId,
      conflict: acrossGroups ? 'rename' : undefined,
    };
    try {
      try {
        await send(request);
      } catch (error) {
        if (acrossGroups || !isFileCollision(error)) throw error;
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
