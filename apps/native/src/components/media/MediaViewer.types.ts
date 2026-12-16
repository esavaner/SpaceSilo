import type { DeviceMediaItem } from '@/lib/device-media-library';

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
    };

export const mediaViewerSourceNeedsServer = (source: MediaViewerSource) => source.kind !== 'device-media';

export const mediaViewerSourceKey = (source: MediaViewerSource) =>
  source.kind === 'file'
    ? JSON.stringify(['file', source.serverId, source.groupId, source.fileUri, source.trashId])
    : source.kind === 'media'
      ? `${source.serverId}:${source.mediaId}${source.fileId ? ':' + source.fileId : ''}`
      : `device:${source.id}`;
