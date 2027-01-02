import { API_PREFIX_PATH, backupCategories, isNonNegativeSafeInteger, isRecord, isSha256 } from '@repo/shared/common';
import type {
  RecoveryDate,
  RecoveryDetails,
  RecoveryDetailsRequest,
  RecoveryGrant,
  RecoveryJob,
  RecoveryPoint,
  RecoverySelection,
} from '@repo/shared/server';
import { hash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Err } from './api-message';
import { backupStats } from './backup-config';
import { manifestLines } from './backup-manifest';
import { recoverySections } from './backup-recovery';
import {
  inspectSnapshot,
  pairDirectory,
  readMetadata,
  snapshotDate,
  snapshotDirectory,
  validSnapshotDate,
  type SnapshotArchive,
} from './backup-snapshot-store';
import { ignoreMissing } from './utils';

export function recoveryPeer(row: RecoveryGrant | RecoveryJob) {
  return {
    ...row,
    pairId: row.id,
    route: API_PREFIX_PATH + '/recovery/peer',
    approval: JSON.stringify([row.id, row.backupId, row.snapshot, row.revision, row.replacement]),
  };
}

// The date picker reads only the publication record and file sizes. Do the
// more expensive integrity check for the single point being claimed.
async function describe(backup: SnapshotArchive, snapshot: string): Promise<RecoveryDate> {
  const damaged = { snapshot, reason: 'damaged' } as const;
  const publishedAt = snapshotDate(snapshot);
  if (!publishedAt) return { snapshot: null, reason: 'damaged' };
  if (backup.pendingDeletion === 'all' || backup.pendingDeletion === snapshot || backup.pendingPublication === snapshot)
    return { snapshot, reason: 'unavailable' };
  const directory = snapshotDirectory(backup, snapshot);
  const meta = await readMetadata(join(directory, 'stats.json'));
  if (!meta) return damaged;
  if (meta.format !== 1) return { snapshot, reason: 'legacy' };
  if (meta.id !== snapshot || meta.createdAt !== publishedAt || !validSnapshotDate(meta.sourceCreatedAt))
    return damaged;
  const { metadataSha256: revision, ...record } = meta;
  if (!isSha256(revision) || hash('sha256', JSON.stringify(record)) !== revision) return damaged;
  if (meta.coverage === 'partial') return { snapshot, reason: 'partial' };
  const categories = meta.categories;
  const counts = isRecord(meta.recovery) && meta.recovery.counts;
  if (
    meta.coverage !== 'complete' ||
    !isRecord(meta.recovery) ||
    !isRecord(counts) ||
    !recoverySections.every((k) => isNonNegativeSafeInteger(counts[k])) ||
    !counts.users ||
    !counts.shelves ||
    !Array.isArray(categories) ||
    categories.length !== 3 ||
    !backupCategories.every((k) => categories.includes(k)) ||
    typeof meta.sourceLabel !== 'string' ||
    !isSha256(meta.manifestSha256) ||
    !isSha256(meta.recovery.sha256)
  )
    return damaged;
  const manifest = await lstat(join(directory, 'manifest.ndjson'));
  const recovery = await lstat(join(directory, 'recovery.ndjson'));
  if (!manifest.isFile() || !manifest.size || !recovery.isFile() || !recovery.size) return damaged;
  if (
    (meta.manifestBytes !== undefined && meta.manifestBytes !== manifest.size) ||
    (meta.recoveryBytes !== undefined && meta.recoveryBytes !== recovery.size)
  )
    return damaged;
  return {
    backupId: backup.id,
    snapshot,
    revision,
    source: meta.sourceLabel,
    publishedAt,
    capturedAt: meta.sourceCreatedAt,
    stats: backupStats(meta.stats),
    users: Number(counts.users),
    shelves: Number(counts.shelves),
    albums: Number(counts.albums),
    albumMembers: Number(counts.albumMembers),
    manifest: { size: manifest.size, sha256: meta.manifestSha256 },
    recovery: { size: recovery.size, sha256: meta.recovery.sha256 },
  };
}

export async function recoveryDates(backup: SnapshotArchive) {
  const names = await readdir(pairDirectory(backup)).catch(ignoreMissing);
  const dates: RecoveryDate[] = [];
  for (const snapshot of (names ?? []).sort().reverse()) {
    if (snapshot.startsWith('.') || (backup.driveRoot && !snapshotDate(snapshot))) continue;
    try {
      dates.push(await describe(backup, snapshot));
    } catch {
      dates.push({ snapshot, reason: 'damaged' });
    }
  }
  return dates;
}

// Only the authenticated archive session can review display names. Stop at
// memberships, before the media rows, and never send the raw export to the app.
export async function recoveryDetails(backup: SnapshotArchive, dto: RecoveryDetailsRequest): Promise<RecoveryDetails> {
  const point = await selectedPoint(backup, dto);
  const file = join(snapshotDirectory(backup, point.snapshot), 'recovery.ndjson');
  const result: RecoveryDetails = { users: [], shelves: [] };
  let section: unknown;
  let index = 0;
  for await (const line of manifestLines(file)) {
    const row: unknown = JSON.parse(line);
    if (!isRecord(row)) throw Err.Conflict('api.backup.damaged');
    if ('section' in row) {
      section = row.section;
      if (section === 'memberships') break;
      continue;
    }
    if (section !== 'users' && section !== 'shelves') continue;
    if (index++ < dto.offset) continue;
    const label = row.name || (section === 'users' && row.email);
    if (typeof label !== 'string') throw Err.Conflict('api.backup.damaged');
    result[section].push(label);
    if (index === dto.offset + 50 && index < point.users + point.shelves) return { ...result, nextOffset: index };
  }
  if (index !== point.users + point.shelves) throw Err.Conflict('api.backup.damaged');
  return result;
}

export async function selectedPoint(
  backup: SnapshotArchive,
  selection: RecoverySelection,
  inspect = false
): Promise<RecoveryPoint> {
  const point = await describe(backup, selection.snapshot).catch(() => null);
  if (
    !point ||
    'reason' in point ||
    selection.revision !== point.revision ||
    (inspect && (await inspectSnapshot(pairDirectory(backup), selection.snapshot)).coverage !== 'complete')
  )
    throw Err.Conflict('api.backup.damaged');
  return point;
}
