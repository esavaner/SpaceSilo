import * as path from 'node:path';

import { isRecord, SUPPORTED_VIDEO_EXTENSIONS } from '@repo/shared/common';

export type VideoAssetMetadata = {
  mediaType: 'video';
  duration?: number;
  width?: number;
  height?: number;
};

export const isSupportedVideo = (filePath: string) =>
  SUPPORTED_VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

const duration = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const dimension = (value: unknown): value is number =>
  typeof value === 'number' && value > 0 && Number.isInteger(value);

function videoDetails(seconds: number | undefined, width: unknown, height: unknown) {
  return {
    ...(seconds !== undefined && { duration: seconds }),
    ...(dimension(width) && { width }),
    ...(dimension(height) && { height }),
  };
}

export function getStoredVideoDetails(metadata: unknown) {
  return isRecord(metadata) && metadata.mediaType === 'video'
    ? videoDetails(duration(metadata.duration), metadata.width, metadata.height)
    : {};
}

// ffprobe also returns numbers as strings. Stored metadata must already be numeric.
const probeNumber = (value: unknown) => (typeof value === 'string' && value.trim() ? Number(value) : value);

export function parseVideoMetadata(stdout: string): VideoAssetMetadata {
  const probe: unknown = JSON.parse(stdout);
  const streams: unknown[] = isRecord(probe) && Array.isArray(probe.streams) ? probe.streams : [];
  const stream = streams.filter(isRecord).find((candidate) => candidate.width || candidate.height);
  const format = isRecord(probe) && isRecord(probe.format) ? probe.format : undefined;
  const seconds = duration(probeNumber(stream?.duration)) ?? duration(probeNumber(format?.duration));
  return {
    mediaType: 'video',
    ...videoDetails(seconds, probeNumber(stream?.width), probeNumber(stream?.height)),
  };
}
