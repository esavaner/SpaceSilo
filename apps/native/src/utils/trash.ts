import type { MediaViewerSource } from '@/components/media/MediaViewer.types';
import type { TrashActionRequest, TrashItem, TrashPageResponse } from '@repo/shared/common';

export type TrashEntry = TrashItem & { serverId: string };
export type TrashCount = TrashPageResponse['counts'][number] & { serverId: string };
export const trashKey = (item: Pick<TrashEntry, 'serverId' | 'kind' | 'id'>) =>
  JSON.stringify([item.serverId, item.kind, item.id]);

export function trashViewer(entries: TrashEntry[], target: TrashEntry) {
  const sources = entries.filter((entry) => entry.kind === target.kind && !entry.isDirectory);
  const items = sources.flatMap<MediaViewerSource>(({ kind, groupId, serverId, id, name }) => {
    if (kind === 'photo') return [{ kind: 'media', serverId, mediaId: id }];
    if (kind === 'file') return [{ kind: 'file', serverId, groupId, fileUri: name, trashId: id }];
    return [];
  });
  const index = sources.findIndex((item) => trashKey(item) === trashKey(target));
  return items[index] ? { items, index } : null;
}

// Whole sections use server-side scopes, even when only their first page has loaded.
export function trashRequests(action: TrashActionRequest['action'], targets: TrashEntry[] | TrashCount[]) {
  const requests = new Map<string, TrashActionRequest & { serverId: string }>();
  for (const target of targets) {
    const { serverId, kind, groupId } = target;
    const key = JSON.stringify([serverId, kind]);
    let request = requests.get(key);
    if (!request) {
      request = { serverId, kind, groupIds: [], action, ids: 'id' in target ? [] : 'all' };
      requests.set(key, request);
    }
    if (!request.groupIds.includes(groupId)) request.groupIds.push(groupId);
    if ('id' in target && request.ids !== 'all') request.ids.push(target.id);
  }
  return [...requests.values()];
}
