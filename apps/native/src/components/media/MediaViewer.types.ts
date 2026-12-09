export type MediaViewerSource =
  | {
      kind: 'file';
      serverId: string;
      groupId: string;
      fileUri: string;
    }
  | {
      kind: 'media';
      serverId: string;
      mediaId: string;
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
    };

export const mediaViewerSourceNeedsServer = (source: MediaViewerSource) => source.kind !== 'device-media';

export const mediaViewerSourceKey = (source: MediaViewerSource) =>
  source.kind === 'file'
    ? `${source.serverId}:${source.groupId}:${source.fileUri}`
    : source.kind === 'media'
      ? `${source.serverId}:${source.mediaId}`
      : `device:${source.id}`;
