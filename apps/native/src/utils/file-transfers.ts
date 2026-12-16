import type { FileTransferResponse, MoveFileRequest, UploadConflict } from '@repo/shared/common';
import { ApiError } from '../api/_client';
import type { FileListItem } from './file-pages';

type Item = Pick<FileListItem, 'name' | 'uri' | 'isDirectory' | 'serverId' | 'groupId'>;

export function transferSource(items: Item[]) {
  const first = items[0];
  if (!first || items.some((item) => item.serverId !== first.serverId)) return 'files.oneServer';
  if (items.some((item) => item.groupId !== first.groupId)) return 'files.oneGroup';
  return first;
}

export function insideSelection(items: Item[], uri: string) {
  return items.some((item) => item.isDirectory && (uri === item.uri || uri.startsWith(item.uri + '/')));
}

export type MoveTarget = {
  serverId: string;
  groupId: string;
  path: string;
  label?: string;
  writable: boolean;
};

export function moveProblem(items: Item[], target: MoveTarget) {
  const source = transferSource(items);
  if (typeof source === 'string') return source;
  if (!target.writable) return 'files.readOnlyDestination';
  if (source.serverId !== target.serverId) return 'files.crossServer';
  if (source.groupId !== target.groupId) return 'files.crossGroup';
  if (insideSelection(items, target.path)) return 'files.insideSelection';
  if (source.uri.split('/').slice(0, -1).join('/') === target.path) return 'files.sameDirectory';
}

export async function transferItems(
  items: Item[],
  newPath: string,
  send: (request: MoveFileRequest) => Promise<FileTransferResponse>,
  resolve: (item: Item) => Promise<UploadConflict | 'cancel' | undefined>
) {
  const outcomes: (FileTransferResponse | { fileUri: string; error: unknown } | { fileUri: string; skipped: true })[] =
    [];
  let succeeded = 0;
  let skipped = 0;
  for (const item of items) {
    const { uri: fileUri, name, groupId } = item;
    const request = { groupId, fileUri, name, newPath };
    try {
      try {
        outcomes.push(await send(request));
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.status !== 409 ||
          error.responseBody?.message !== 'api.filesUploadCollision'
        )
          throw error;
        const conflict = await resolve(item);
        if (conflict === 'cancel') break;
        if (conflict === 'skip') {
          outcomes.push({ fileUri, skipped: true });
          skipped++;
          continue;
        }
        outcomes.push(await send({ ...request, conflict }));
      }
      succeeded++;
    } catch (error) {
      outcomes.push({ fileUri, error });
    }
  }
  return { outcomes, succeeded, skipped, failed: outcomes.length - succeeded - skipped };
}
