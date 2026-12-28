import { isRecord } from '@repo/shared/common';
import type { Backup, BackupSnapshot, BackupStatsResponse } from '@repo/shared/server';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { invalidPath } from './api-message';
import { inspectManifest, manifestLines, type SnapshotEntry } from './backup-manifest';
import { environment } from './env.validation';
import { childPath } from './file-scope';
import { resolveStorageNamespacePath } from './shelf-path';
import { ignoreMissing } from './utils';

type Snapshot = {
  id: string;
  createdAt: string | null;
  sourceCreatedAt: string | null;
  stats?: BackupStatsResponse;
  damage?: BackupSnapshot['damage'];
};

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

export function pairDirectory(backup: Backup) {
  const directory = childPath(resolveStorageNamespacePath('_backups'), backup.id);
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (stats && !stats.isDirectory()) throw invalidPath();
  return directory;
}

export function snapshotDirectory(backup: Backup, id: string) {
  if (!snapshotDate(id)) throw invalidPath();
  const directory = childPath(pairDirectory(backup), id);
  if (!lstatSync(directory).isDirectory()) throw invalidPath();
  return directory;
}

export async function* snapshotEntries(backup: Backup, id: string, start = 0): AsyncGenerator<SnapshotEntry> {
  const file = path.join(snapshotDirectory(backup, id), 'manifest.ndjson');
  if (!(await fs.lstat(file)).isFile()) throw invalidPath();
  for await (const line of manifestLines(file, start)) yield JSON.parse(line);
}

async function readMetadata(file: string) {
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
  if (!sourceCreatedAt || !isDeepStrictEqual(meta?.stats, stats)) return { ...info, stats, damage: 'metadata' };
  return { ...info, stats };
}

export async function listSnapshots(backup: Backup): Promise<Snapshot[]> {
  // Only a missing pair directory on available storage represents a first run.
  if (!(await fs.lstat(environment.storagePath)).isDirectory()) throw invalidPath();
  const directory = pairDirectory(backup);
  if (backup.pendingDeletion === 'all') return [];
  const names = (await fs.readdir(directory).catch(ignoreMissing)) ?? [];
  const snapshots: Snapshot[] = [];
  for (const id of names.sort().reverse())
    if (!id.startsWith('.') && id !== backup.pendingDeletion) snapshots.push(await inspectSnapshot(directory, id));
  return snapshots;
}

export function publicSnapshot({ id, sourceCreatedAt: createdAt, damage, stats }: Snapshot): BackupSnapshot {
  if (damage === 'identifier') return { id: null, createdAt: null, damage };
  if (damage === 'metadata') return { id, createdAt, damage, stats: stats! };
  if (damage === 'manifest') return { id, createdAt, damage };
  return { id, createdAt: createdAt! };
}

// Bind a confirmation to the receiver's current list, including any damaged copies.
export function snapshotRevision(backup: Backup, snapshots: Snapshot[]) {
  return createHash('sha256')
    .update(JSON.stringify([backup.id, backup.unlinked, backup.pendingDeletion, snapshots]))
    .digest('hex');
}

// One latest generation plus the newest *previous* generation in each UTC
// bucket. A second run today must not immediately replace today's only copy.
export function expiredSnapshots(backups: Snapshot[], policy: Pick<Backup, 'daily' | 'weekly' | 'monthly'>) {
  const days = new Set<string>();
  const weeks = new Set<number>();
  const months = new Set<string>();
  const healthy = backups.filter((snapshot) => !snapshot.damage);
  return healthy.slice(1).filter(({ createdAt }) => {
    if (!createdAt) return false;
    const day = createdAt.slice(0, 10);
    // The Unix epoch starts on Thursday. Start each week on Monday.
    const week = Math.floor((Date.parse(createdAt) / 86_400_000 + 3) / 7);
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

export async function pruneSnapshots(backup: Backup) {
  const removing = path.join(pairDirectory(backup), '.removing');
  const remove = () => fs.rm(removing, { recursive: true, force: true });
  await remove();
  for (const { id } of expiredSnapshots(await listSnapshots(backup), backup)) {
    // Never leave partially pruned snapshots visible after a crash.
    await fs.rename(snapshotDirectory(backup, id), removing);
    await remove();
  }
}
