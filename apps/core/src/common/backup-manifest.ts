import { BadRequestException } from '@nestjs/common';
import { backupOption, isNonNegativeSafeInteger, isRecord, isSha256, type BackupCategory } from '@repo/shared/common';
import type { BackupStatsResponse } from '@repo/shared/server';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { invalidPath } from './api-message';
import { childPath } from './file-scope';
import { mediaFileVersion } from './media-assets';
import { ignoreMissing } from './utils';

export const noteFile = /^notes\/data\/([a-zA-Z0-9_-]+)\.json$/;
export const snapshotPageSize = 128;

export type SnapshotEntry = {
  path: string;
  size: number;
  version: string;
  mtimeMs: number;
  sha256: string | null;
  stored?: string;
};

// Both peers must commit to the same fields in the same order.
export const snapshotDigestEntry = ({ path, size }: Pick<SnapshotEntry, 'path' | 'size'>, sha256: string | null) =>
  JSON.stringify([path, size, sha256]);

export function emptyStats(): BackupStatsResponse {
  return {
    photos: { count: 0, sizeBytes: 0 },
    files: { count: 0, sizeBytes: 0 },
    notes: { count: 0, sizeBytes: 0 },
    totalCount: 0,
    totalSizeBytes: 0,
  };
}

export function countFile(stats: BackupStatsResponse, entry: SnapshotEntry) {
  const category = entry.path.split('/')[0] as BackupCategory;
  stats[category].sizeBytes += entry.size;
  stats.totalSizeBytes += entry.size;
  if (entry.path !== 'notes/manifest.json') {
    stats[category].count++;
    stats.totalCount++;
  }
}

// Both scans use sorted names within each directory (so a/b precedes a.txt).
export function comparePaths(a: string, b: string) {
  const left = a.split('/');
  const right = b.split('/');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length;
}

// Validate each component individually, before any normalization or joining.
export function snapshotPath(directory: string, relative: string) {
  const parts = relative.split('/');
  if (!Object.hasOwn(backupOption, parts[0]) || parts[1]?.startsWith('_')) throw invalidPath();
  return parts.reduce((parent, name) => childPath(parent, name), directory);
}

export function validEntry(value: unknown): value is SnapshotEntry {
  if (!isRecord(value)) return false;
  const { path, size, version, mtimeMs, sha256, stored } = value;
  if (
    Object.keys(value).length !== (sha256 === null ? 5 : 6) ||
    typeof path !== 'string' ||
    !isNonNegativeSafeInteger(size) ||
    !isSha256(version) ||
    typeof mtimeMs !== 'number' ||
    !Number.isFinite(new Date(mtimeMs).getTime())
  )
    return false;
  snapshotPath('.', path);
  const notes = path === 'notes' || path.startsWith('notes/');
  if (sha256 === null)
    return size === 0 && stored === undefined && (!notes || path === 'notes' || path === 'notes/data');
  if (!isSha256(sha256) || typeof stored !== 'string' || !stored) return false;
  return notes ? path === 'notes/manifest.json' || noteFile.test(path) : path.split('/').length >= 3;
}

// A damaged file can lose all its delimiters. Never buffer a whole manifest
// as a single line. Entries fit within the peer's 256 KiB metadata limit.
export async function* manifestLines(file: string, start = 0) {
  let rest = '';
  for await (const chunk of createReadStream(file, { start, encoding: 'utf8' })) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    if (rest.length > 256 * 1024) throw invalidPath();
    for (const line of lines) yield line;
  }
  if (rest) throw invalidPath();
}

type Summary = { stats: BackupStatsResponse; sha256: string };
// Paging, incremental planning and retention revisit immutable manifests. Recheck
// their filesystem identity on each access, never cache a directory listing.
const inspected = new Map<string, { version: string; summary: Summary | null }>();

async function summarize(file: string, size: bigint): Promise<Summary | null> {
  const stats = emptyStats();
  const hash = createHash('sha256');
  let bytes = 0;
  let previous: SnapshotEntry | undefined;
  for await (const line of manifestLines(file)) {
    const entry: unknown = JSON.parse(line);
    if (!validEntry(entry) || (previous && comparePaths(entry.path, previous.path) <= 0)) return null;
    // Both paged readers advance by the writer's exact NDJSON byte lengths.
    if (JSON.stringify(entry) !== line) return null;
    const parent = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
    if (parent && !(previous?.path.startsWith(parent) || (previous?.sha256 === null && previous.path + '/' === parent)))
      return null;
    if (entry.sha256 !== null) countFile(stats, entry);
    bytes += Buffer.byteLength(line) + 1;
    hash.update(line).update('\n');
    previous = entry;
  }
  if (!previous || BigInt(bytes) !== size || !isNonNegativeSafeInteger(stats.totalSizeBytes)) return null;
  return { stats, sha256: hash.digest('hex') };
}

export async function inspectManifest(file: string) {
  const stat = await fs.lstat(file, { bigint: true }).catch(ignoreMissing);
  if (!stat?.isFile()) return null;
  const version = mediaFileVersion(stat);
  const cached = inspected.get(file);
  if (cached?.version === version) return cached.summary;
  let summary: Summary | null;
  try {
    summary = await summarize(file, stat.size);
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof BadRequestException))
      ignoreMissing(error as NodeJS.ErrnoException);
    summary = null;
  }
  if (inspected.size >= 2048) inspected.delete(inspected.keys().next().value!);
  inspected.set(file, { version, summary });
  return summary;
}
