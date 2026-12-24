import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import type { DeviceMediaItem } from '@/lib/device-media-library';
import type { GalleryPhotoItem } from '../gallery/GalleryBrowserGrid';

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
