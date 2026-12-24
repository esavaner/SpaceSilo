import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import type { DeviceMediaItem } from '@/lib/device-media-library';
import type { GalleryPhotoItem } from '../gallery/GalleryBrowserGrid';
import { fileBasename } from '@repo/shared/common';

export type MediaViewerSource =
  | {
      kind: 'file';
      serverId: string;
      groupId: string;
      fileUri: string;
      trashId?: string;
    }
  | {
      kind: 'media';
      serverId: string;
      mediaId: string;
      fileId?: string;
      gallery?: GalleryPhotoItem;
    }
  | {
      kind: 'device-media';
      id: string;
      name: string;
      uri: string;
      mimeType: string;
      size: number;
      createdAt: Date;
      modifiedAt: Date | null;
      deviceItem?: DeviceMediaItem;
      backup?: { serverId: string; accountId: string; mediaId: string };
    };

export function viewerPage(source?: MediaViewerSource, files?: Extract<MediaViewerSource, { kind: 'file' }>[]) {
  if (source?.kind !== 'file' || !files) return { items: source ? [source] : [], activeIndex: 0 };
  const index = files.findIndex((item) => item.fileUri === source.fileUri);
  if (index >= 0) return { items: files, activeIndex: index };

  // A direct link can be newer than the cached folder. Insert it without changing the cache.
  const name = fileBasename(source.fileUri);
  const next = files.findIndex((item) => fileBasename(item.fileUri).localeCompare(name) > 0);
  const activeIndex = next < 0 ? files.length : next;
  return { items: [...files.slice(0, activeIndex), source, ...files.slice(activeIndex)], activeIndex };
}

export const mediaViewerSourceKey = (source: MediaViewerSource) =>
  source.kind === 'file'
    ? JSON.stringify(['file', source.serverId, source.groupId, source.fileUri, source.trashId])
    : source.kind === 'media'
      ? source.gallery?.deviceId && !source.fileId
        ? `device:${source.gallery.deviceId}`
        : `${source.serverId}:${source.mediaId}${source.fileId ? ':' + source.fileId : ''}`
      : `device:${source.id}`;

export function mediaViewerServer(source: MediaViewerSource, servers: ServerConnectionWithClient[]) {
  if (source.kind === 'device-media') return;
  return servers.find(
    (server) =>
      server.id === source.serverId &&
      (source.kind !== 'media' || !source.gallery || server.client.account?.id === source.gallery.accountId)
  );
}
