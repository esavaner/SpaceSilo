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
    };

export const mediaViewerSourceKey = (source: MediaViewerSource) =>
  source.kind === 'file'
    ? `${source.serverId}:${source.groupId}:${source.fileUri}`
    : `${source.serverId}:${source.mediaId}`;
