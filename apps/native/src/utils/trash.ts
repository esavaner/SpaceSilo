import { galleryItemKey } from './gallery-feed-merge';
import {
  trashSectionByKind,
  type TrashAction,
  type TrashActionRequest,
  type TrashItem,
  type TrashPageResponse,
} from '@repo/shared/common';

export type TrashEntry = TrashItem & { serverId: string };
export type TrashCount = TrashPageResponse['counts'][number] & { serverId: string };
export const trashKey = (item: Pick<TrashEntry, 'serverId' | 'kind' | 'id'>) =>
  trashSectionByKind[item.kind] === 'photos'
    ? galleryItemKey({ serverId: item.serverId, type: item.kind, id: item.id })
    : JSON.stringify([item.serverId, item.kind, item.id]);

// Whole sections use server-side scopes, even when only their first page has loaded.
export function trashRequests(action: TrashAction, targets: TrashEntry[] | TrashCount[]) {
  const requests = new Map<string, TrashActionRequest & { serverId: string }>();
  for (const target of targets) {
    const { serverId, kind, shelfId } = target;
    const key = JSON.stringify([serverId, kind]);
    let request = requests.get(key);
    if (!request) {
      request = { serverId, kind, shelfIds: [], action, ids: 'id' in target ? [] : 'all' };
      requests.set(key, request);
    }
    if (!request.shelfIds.includes(shelfId)) request.shelfIds.push(shelfId);
    if ('id' in target && request.ids !== 'all') request.ids.push(target.id);
  }
  return [...requests.values()];
}
