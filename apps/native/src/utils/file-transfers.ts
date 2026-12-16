import type { FileTransferResponse, MoveFileRequest } from '@repo/shared/common';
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

export async function transferItems(
  items: Item[],
  newPath: string,
  send: (request: MoveFileRequest) => Promise<FileTransferResponse>
) {
  const outcomes: (FileTransferResponse | { fileUri: string; error: unknown })[] = [];
  let succeeded = 0;
  for (const { uri: fileUri, name, groupId } of items) {
    try {
      outcomes.push(await send({ groupId, fileUri, name, newPath }));
      succeeded++;
    } catch (error) {
      outcomes.push({ fileUri, error });
    }
  }
  return { outcomes, succeeded, failed: items.length - succeeded };
}
