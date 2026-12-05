import type { Prisma } from '@repo/shared/server';
import { parseExif } from './media-assets';

type StoredMetadata = Prisma.InputJsonObject & { capturedAt?: string | null };
type Photo = { createdAt: Date; capturedAt?: Date | null; metadata?: unknown };

const asStoredMetadata = (metadata: unknown): StoredMetadata | null =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...(metadata as StoredMetadata) } : null;

const toDate = (value: unknown): Date | null => {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const normalized = typeof value === 'string' ? value.replace(/^(\d{4}):(\d{2}):(\d{2})(?:\s|T)/, '$1-$2-$3T') : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const metadataCapturedAt = (metadata: unknown) => toDate(asStoredMetadata(metadata)?.capturedAt);

export const withCapturedAt = (metadata: unknown, capturedAt: Date | null): StoredMetadata | undefined => {
  const stored = asStoredMetadata(metadata) ?? {};
  if (capturedAt) {
    return { ...stored, capturedAt: capturedAt.toISOString() };
  }

  return Object.keys(stored).length > 0 ? stored : undefined;
};

export const resolveCapturedAt = (photo: Photo) =>
  metadataCapturedAt(photo.metadata) ?? photo.capturedAt ?? photo.createdAt;

export { parseExif };

export async function extractCapturedAt(source: Buffer | string): Promise<Date | null> {
  try {
    const exif = await parseExif(source, { pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate'] });
    return toDate(exif?.DateTimeOriginal ?? exif?.CreateDate ?? exif?.ModifyDate);
  } catch {
    return null;
  }
}
