import type { Prisma } from '@repo/shared/server';
import { parseExif } from './media-assets';

export const asStoredMetadata = (metadata: unknown): Prisma.InputJsonObject =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Prisma.InputJsonObject) : {};

const toDate = (value: unknown): Date | null => {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const normalized = typeof value === 'string' ? value.replace(/^(\d{4}):(\d{2}):(\d{2})(?:\s|T)/, '$1-$2-$3T') : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
};

export async function extractCapturedAt(source: Buffer | string): Promise<Date | null> {
  try {
    const exif = await parseExif(source, { pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate'] });
    return toDate(exif?.DateTimeOriginal ?? exif?.CreateDate ?? exif?.ModifyDate);
  } catch {
    return null;
  }
}
