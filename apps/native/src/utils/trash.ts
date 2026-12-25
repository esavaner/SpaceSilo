import { galleryItemKey } from './gallery-feed-merge';
import { fileResources, galleryResources } from '@/utils/list-state';
import type { GalleryAlbumItem, GalleryPhotoItem } from '@/components/gallery/GalleryBrowserGrid';
import type { MediaViewerSource } from '@/components/media/MediaViewer.types';
import type { TrashActionRequest, TrashItem, TrashPageResponse } from '@repo/shared/common';

export type TrashEntry = TrashItem & { serverId: string };
export type TrashCount = TrashPageResponse['counts'][number] & { serverId: string };
export const trashKey = (item: Pick<TrashEntry, 'serverId' | 'kind' | 'id'>) =>
  item.kind === 'album' || item.kind === 'photo'
    ? galleryItemKey({ serverId: item.serverId, type: item.kind, id: item.id })
    : JSON.stringify([item.serverId, item.kind, item.id]);

export function trashViewer(
  entries: (TrashEntry & { tile?: GalleryPhotoItem | GalleryAlbumItem })[],
  target: TrashEntry
) {
  const sources = entries.filter((entry) => entry.kind === target.kind && !entry.isDirectory);
  const items = sources.flatMap<MediaViewerSource>(({ kind, groupId, serverId, id, name, tile }) => {
    if (kind === 'photo')
      return [{ kind: 'media', serverId, mediaId: id, gallery: tile?.type === 'photo' ? tile : undefined }];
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

// A response can be lost after a change, so refresh all attempted scopes.
export function trashRefreshKeys(tasks: ReturnType<typeof trashRequests>) {
  const keys: string[][] = [];
  const galleryServers = new Set<string>();
  for (const { kind, serverId } of tasks) {
    if (kind === 'file') {
      keys.push(['trash', serverId, 'files']);
      for (const resource of fileResources) keys.push([resource, serverId]);
    } else if (kind === 'note') {
      keys.push(['trash', serverId, 'notes'], ['notes', serverId]);
    } else if (!galleryServers.has(serverId)) {
      galleryServers.add(serverId);
      keys.push(['trash', serverId, 'photos']);
      for (const resource of galleryResources) keys.push([resource, serverId]);
    }
  }
  return keys;
}
