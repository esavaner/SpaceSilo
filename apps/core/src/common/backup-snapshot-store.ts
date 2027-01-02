import { DAY_MS, isRecord, isSha256 } from '@repo/shared/common';
import type { Backup, BackupHoldPreview, BackupSnapshot, BackupStatsResponse } from '@repo/shared/server';
import { hash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Err, invalidPath } from './api-message';
import { purgeBackup } from './backup-usage';
import { inspectManifest, manifestLines, type SnapshotEntry } from './backup-manifest';
import { environment } from './env.validation';
import { childPath } from './file-scope';
import { hashFile, mediaFileVersion } from './media-assets';
import type { PrismaService } from './prisma.service';
import { resolveStorageNamespacePath } from './shelf-path';
import { ignoreMissing } from './utils';

type Snapshot = {
  id: string;
  pinned?: boolean;
  holdUntil?: string;
  createdAt: string | null;
  sourceCreatedAt: string | null;
  stats?: BackupStatsResponse;
  damage?: BackupSnapshot['damage'];
  coverage?: 'complete' | 'partial';
};

const recoveryHashes = new Map<string, string>();

export function rememberRecovery(version: string, sha256: string) {
  if (recoveryHashes.size >= 2048) recoveryHashes.delete(recoveryHashes.keys().next().value!);
  recoveryHashes.set(version, sha256);
}

async function intactRecovery(directory: string, recovery: unknown) {
  if (!isRecord(recovery) || !isSha256(recovery.sha256)) return false;
  const file = path.join(directory, 'recovery.ndjson');
  const stat = await fs.lstat(file, { bigint: true }).catch(ignoreMissing);
  if (!stat?.isFile()) return false;
  const version = mediaFileVersion(stat);
  let cached = recoveryHashes.get(version);
  if (!cached) {
    cached = await hashFile(file);
    rememberRecovery(version, cached);
  }
  return cached === recovery.sha256;
}

const snapshotId = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

export function validSnapshotDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function snapshotDate(id: string) {
  const parts = snapshotId.exec(id);
  if (!parts) return null;
  const date = parts[1] + ':' + parts[2] + ':' + parts[3];
  return validSnapshotDate(date) ? date : null;
}

export type SnapshotArchive = Pick<Backup, 'id' | 'pendingPublication' | 'pendingDeletion'> & { driveRoot?: string };

export function pairDirectory(backup: SnapshotArchive) {
  if (backup.driveRoot) return backup.driveRoot;
  const directory = childPath(resolveStorageNamespacePath('_backups'), backup.id);
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (stats && !stats.isDirectory()) throw invalidPath();
  return directory;
}

export function snapshotDirectory(backup: SnapshotArchive, id: string) {
  if (!snapshotDate(id)) throw invalidPath();
  const directory = childPath(pairDirectory(backup), id);
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (!stats) throw Err.NotFound('api.backupsErrorNotFound');
  if (!stats.isDirectory()) throw invalidPath();
  return directory;
}

export async function* snapshotEntries(backup: SnapshotArchive, id: string, start = 0): AsyncGenerator<SnapshotEntry> {
  const file = path.join(snapshotDirectory(backup, id), 'manifest.ndjson');
  if (!(await fs.lstat(file)).isFile()) throw invalidPath();
  for await (const line of manifestLines(file, start)) yield JSON.parse(line);
}

export async function readMetadata(file: string) {
  const stat = await fs.lstat(file).catch(ignoreMissing);
  if (!stat?.isFile() || stat.size > 16 * 1024) return;
  const data = await fs.readFile(file, 'utf8').catch(ignoreMissing);
  if (!data) return;
  try {
    const parsed: unknown = JSON.parse(data);
    if (isRecord(parsed)) return parsed;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export async function inspectSnapshot(pair: string, id: string): Promise<Snapshot> {
  const createdAt = snapshotDate(id);
  if (!createdAt) return { id, createdAt, sourceCreatedAt: null, damage: 'identifier' };
  const directory = childPath(pair, id);
  if (!(await fs.lstat(directory).catch(ignoreMissing))?.isDirectory())
    return { id, createdAt, sourceCreatedAt: null, damage: 'manifest' };
  const meta = await readMetadata(path.join(directory, 'stats.json'));
  if (meta?.id !== undefined && meta.id !== id) return { id, createdAt, sourceCreatedAt: null, damage: 'identifier' };
  // The receiver's directory time cannot substitute for the source's shelf/owner cutoff.
  const sourceCreatedAt =
    meta?.createdAt === createdAt && validSnapshotDate(meta.sourceCreatedAt) ? meta.sourceCreatedAt : null;
  const info = { id, createdAt, sourceCreatedAt };
  const manifest = await inspectManifest(path.join(directory, 'manifest.ndjson'));
  if (!manifest || (meta?.manifestSha256 !== undefined && meta.manifestSha256 !== manifest.sha256))
    return { ...info, damage: 'manifest' };
  const stats = manifest.stats;
  if (!sourceCreatedAt || !meta) return { ...info, stats, damage: 'metadata' };
  const { metadataSha256, ...bound } = meta;
  // Rebuilding only the counters is safe. A corrupt capture time cannot be
  // trusted for the selective restore cutoff.
  if (bound.format === 1 && hash('sha256', JSON.stringify({ ...bound, stats })) !== metadataSha256)
    return { ...info, sourceCreatedAt: null, stats, damage: 'metadata' };
  if (
    !isDeepStrictEqual(bound.stats, stats) ||
    (bound.format === 1 && bound.coverage === 'complete' && !(await intactRecovery(directory, bound.recovery)))
  )
    return { ...info, stats, damage: 'metadata' };
  return { ...info, stats, coverage: bound.format === 1 && bound.coverage === 'complete' ? 'complete' : 'partial' };
}

function holdUntil(publishedAt: string | null, days: number, now: number) {
  if (!publishedAt || !days) return;
  const end = Date.parse(publishedAt) + days * DAY_MS;
  return end > now ? new Date(end).toISOString() : undefined;
}

async function snapshotNames(directory: string) {
  // Only a missing pair directory on available storage represents a first run.
  if (!(await fs.lstat(environment.storagePath)).isDirectory()) throw invalidPath();
  return new Set(await fs.readdir(directory).catch(ignoreMissing));
}

// Directory IDs record the receiver's publication time even for damaged copies.
export async function previewHold(backup: Backup, days: number): Promise<BackupHoldPreview> {
  const affected: BackupHoldPreview['affected'] = [];
  const now = Date.now();
  const names = await snapshotNames(pairDirectory(backup));
  for (const id of [...names].sort().reverse()) {
    const publishedAt = snapshotDate(id);
    if (publishedAt && holdUntil(publishedAt, backup.holdDays, now))
      affected.push({ publishedAt, holdUntil: holdUntil(publishedAt, days, now) });
  }
  const revision = hash('sha256', JSON.stringify([backup.id, backup.unlinked, backup.holdDays, days, affected]));
  return { revision, currentDays: backup.holdDays, affected };
}

export async function listSnapshots(backup: Backup, pins = new Set<string>()): Promise<Snapshot[]> {
  if (backup.pendingDeletion === 'all') return [];
  const directory = pairDirectory(backup);
  const names = await snapshotNames(directory);
  // Keep a missing pinned copy visible for explicit unpinning before pair cleanup.
  for (const id of pins) names.add(id);
  const snapshots: Snapshot[] = [];
  const now = Date.now();
  for (const id of [...names].sort().reverse()) {
    if (id.startsWith('.') || id === backup.pendingDeletion) continue;
    const snapshot = await inspectSnapshot(directory, id);
    snapshot.holdUntil = holdUntil(snapshot.createdAt, backup.holdDays, now);
    if (pins.has(id)) snapshot.pinned = true;
    snapshots.push(snapshot);
  }
  return snapshots;
}

export async function snapshotInventory(prisma: PrismaService, backup: Backup) {
  const pins = await prisma.backupPin.findMany({ where: { backupId: backup.id }, select: { snapshot: true } });
  return listSnapshots(backup, new Set(pins.map((pin) => pin.snapshot)));
}

export function publicSnapshot({
  id,
  pinned,
  holdUntil,
  sourceCreatedAt: createdAt,
  createdAt: publishedAt,
  damage,
  stats,
  coverage,
}: Snapshot): BackupSnapshot {
  if (damage === 'identifier')
    return { id: pinned && publishedAt ? id : null, createdAt: null, damage, pinned, holdUntil };
  if (damage === 'metadata') return { id, createdAt, damage, stats: stats!, pinned, holdUntil };
  if (damage === 'manifest') return { id, createdAt, damage, pinned, holdUntil };
  return { id, createdAt: createdAt!, publishedAt: publishedAt!, coverage, pinned, holdUntil };
}

export function completeTimes(snapshots: Snapshot[]) {
  const latest = snapshots.find((item) => !item.damage && item.coverage === 'complete');
  return {
    lastCompleteAt: latest?.sourceCreatedAt ? new Date(latest.sourceCreatedAt) : null,
    lastCompletePublishedAt: latest?.createdAt ? new Date(latest.createdAt) : null,
  };
}

// Bind a confirmation to the receiver's current list, including any damaged copies.
export function snapshotRevision(backup: Backup, snapshots: Snapshot[]) {
  return hash(
    'sha256',
    JSON.stringify([backup.id, backup.unlinked, backup.pendingDeletion, backup.holdDays, snapshots])
  );
}

// One latest generation plus the newest *previous* generation in each UTC
// bucket. A second run today must not immediately replace today's only copy.
export function expiredSnapshots(backups: Snapshot[], policy: Pick<Backup, 'daily' | 'weekly' | 'monthly'>) {
  // A pin is extra history and must not consume an ordinary retention slot.
  const healthy = backups.filter((snapshot) => !snapshot.damage && !snapshot.pinned);
  return [true, false].flatMap((complete) =>
    expiredHistory(
      healthy.filter((snapshot) => (snapshot.coverage === 'complete') === complete),
      policy
    )
  );
}

function expiredHistory(healthy: Snapshot[], policy: Pick<Backup, 'daily' | 'weekly' | 'monthly'>) {
  const days = new Set<string>();
  const weeks = new Set<number>();
  const months = new Set<string>();
  return healthy.slice(1).filter(({ createdAt }) => {
    if (!createdAt) return false;
    const day = createdAt.slice(0, 10);
    // The Unix epoch starts on Thursday. Start each week on Monday.
    const week = Math.floor((Date.parse(createdAt) / DAY_MS + 3) / 7);
    const month = createdAt.slice(0, 7);
    const daily = days.size < policy.daily && !days.has(day);
    const weekly = weeks.size < policy.weekly && !weeks.has(week);
    const monthly = months.size < policy.monthly && !months.has(month);
    days.add(day);
    weeks.add(week);
    months.add(month);
    return !daily && !weekly && !monthly;
  });
}

export async function pruneSnapshots(prisma: PrismaService, backup: Backup, held: Set<string>, signal?: AbortSignal) {
  const removing = path.join(pairDirectory(backup), '.removing');
  const remove = () => purgeBackup(prisma, backup, path.dirname(removing), '.removing', 'committedBytes');
  signal?.throwIfAborted();
  await remove();
  if (backup.unlinked || backup.frozen || !backup.lastPublication || !backup.cleanupPending) return;
  const inventory = await snapshotInventory(prisma, backup);
  if (!inventory.some((item) => item.id === backup.lastPublication && !item.damage)) return;
  for (const { id, holdUntil } of expiredSnapshots(inventory, backup)) {
    if (holdUntil || held.has(id)) continue;
    signal?.throwIfAborted();
    // Never leave partially pruned snapshots visible after a crash.
    await fs.rename(snapshotDirectory(backup, id), removing);
    await remove();
  }
}
