import type { Prisma } from '@repo/shared/server';
import exifr from 'exifr';
import sharp from 'sharp';

type StoredMetadata = Prisma.InputJsonObject & { capturedAt?: string | null };
type Photo = { createdAt: Date; capturedAt?: Date | null; metadata?: unknown };
type ExifrOptions = { pick?: Array<string | number> };
const EXIF_PREFIX = Buffer.from('Exif\0\0');

const asStoredMetadata = (metadata: unknown): StoredMetadata | null =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...(metadata as StoredMetadata) } : null;

const toDate = (value: unknown): Date | null => {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const date = new Date(value);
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

export async function parseExif(source: Buffer | string, options?: ExifrOptions) {
  let input: Buffer;
  if (typeof source === 'string') {
    const { exif } = await sharp(source).metadata();
    if (!exif) {
      return undefined;
    }
    input = exif.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX) ? exif.subarray(EXIF_PREFIX.length) : exif;
  } else {
    input = source;
  }

  const result: unknown = await exifr.parse(input, options);
  return result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
}

export async function extractCapturedAt(source: Buffer | string): Promise<Date | null> {
  try {
    const exif = await parseExif(source, { pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate'] });
    return toDate(exif?.DateTimeOriginal ?? exif?.CreateDate ?? exif?.ModifyDate);
  } catch {
    return null;
  }
}
