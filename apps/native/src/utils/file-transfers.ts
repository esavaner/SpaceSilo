import type { FileTransferResponse, MoveFileRequest, UploadConflict } from '@repo/shared/common';
import { ApiError } from '../api/_client';
import { fileParentPath, type FileListItem } from './file-pages';
import { crossesGroups, sameGroup, type GroupLocation, type TransferAction } from './group-transfers';

type Item = Pick<FileListItem, 'name' | 'uri' | 'isDirectory' | 'serverId' | 'groupId'>;

export function transferSource(items: Item[]) {
  const first = items[0];
  if (!first || items.some((item) => item.serverId !== first.serverId)) return 'files.oneServer';
  return first;
}

type Destination = GroupLocation & { path: string };

export function insideSelection(items: Item[], target: Destination) {
  return items.some(
    (item) =>
      item.isDirectory &&
      sameGroup(item, target) &&
      (target.path === item.uri || target.path.startsWith(item.uri + '/'))
  );
}

export function alreadyHere(item: Item, target: Destination) {
  return sameGroup(item, target) && fileParentPath(item.uri) === target.path;
}

export type MoveTarget = Destination & {
  label?: string;
  writable: boolean;
};

export function moveProblem(items: Item[], target: MoveTarget) {
  const source = transferSource(items);
  if (typeof source === 'string') return source;
  if (!target.writable) return 'files.readOnlyDestination';
  if (source.serverId !== target.serverId) return 'files.crossServer';
  if (insideSelection(items, target)) return 'files.insideSelection';
  if (items.every((item) => alreadyHere(item, target))) return 'files.sameDirectory';
}

type TransferOutcome =
  FileTransferResponse | (Pick<FileTransferResponse, 'groupId' | 'fileUri'> & ({ error: unknown } | { skipped: true }));

export async function transferItems(
  items: Item[],
  target: Destination,
  action: TransferAction,
  send: (request: MoveFileRequest) => Promise<FileTransferResponse>,
  resolve: (item: Item) => Promise<UploadConflict | 'cancel' | undefined>
) {
  const outcomes: TransferOutcome[] = [];
  const acrossGroups = crossesGroups(items, target);
  let succeeded = 0;
  let skipped = 0;
  for (const item of items) {
    const { uri: fileUri, name, groupId } = item;
    if (action === 'move' && alreadyHere(item, target)) {
      outcomes.push({ groupId, fileUri, skipped: true });
      skipped++;
      continue;
    }
    const request: MoveFileRequest = {
      groupId,
      fileUri,
      name,
      newPath: target.path,
      destinationGroupId: target.groupId,
      conflict: acrossGroups ? 'rename' : undefined,
    };
    try {
      try {
        outcomes.push(await send(request));
      } catch (error) {
        if (
          acrossGroups ||
          !(error instanceof ApiError) ||
          error.status !== 409 ||
          error.responseBody?.message !== 'api.filesUploadCollision'
        )
          throw error;
        const conflict = await resolve(item);
        if (conflict === 'cancel') break;
        if (conflict === 'skip') {
          outcomes.push({ groupId, fileUri, skipped: true });
          skipped++;
          continue;
        }
        outcomes.push(await send({ ...request, conflict }));
      }
      succeeded++;
    } catch (error) {
      outcomes.push({ groupId, fileUri, error });
    }
  }
  return { outcomes, succeeded, skipped, failed: outcomes.length - succeeded - skipped };
}
