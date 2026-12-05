import * as path from 'node:path';

export const SUPPORTED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

export type VideoAssetMetadata = {
  mediaType: 'video';
  duration?: number;
  width?: number;
  height?: number;
};

export const isSupportedVideo = (filePath: string) =>
  SUPPORTED_VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asFiniteNumber = (value: unknown) => {
  const parsed = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const asPositiveInteger = (value: unknown) => {
  const parsed = asFiniteNumber(value);
  return parsed && Number.isInteger(parsed) ? parsed : undefined;
};

export function parseVideoMetadata(stdout: string): VideoAssetMetadata {
  const probe = asRecord(JSON.parse(stdout));
  const streams = Array.isArray(probe?.streams) ? probe.streams.map(asRecord) : [];
  const stream = streams.find((candidate) => candidate?.width || candidate?.height) ?? null;
  const format = asRecord(probe?.format);
  const duration = asFiniteNumber(stream?.duration) ?? asFiniteNumber(format?.duration);
  const width = asPositiveInteger(stream?.width);
  const height = asPositiveInteger(stream?.height);

  return {
    mediaType: 'video',
    ...(duration !== undefined ? { duration } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}
