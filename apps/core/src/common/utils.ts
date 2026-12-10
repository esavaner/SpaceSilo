import { parse } from 'node:path';

export const uniqueIds = (ids?: string[]) => [...new Set((ids ?? []).filter(Boolean))];

type Dated = { id: string; capturedAt?: Date | null; createdAt: Date };

// Newest first; ties broken by id so paging stays stable.
export const compareNewest = (left: Dated, right: Dated) =>
  +(right.capturedAt ?? right.createdAt) - +(left.capturedAt ?? left.createdAt) || right.id.localeCompare(left.id);

export const numberedFilename = (filename: string, index: number) => {
  if (!index) return filename;
  const { name, ext } = parse(filename);
  return `${name} (${index})${ext}`;
};
