import type { Backup, BackupStatsResponse } from '@repo/shared/server';
import { createReadStream, lstatSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Err } from './api-message';
import { childPath } from './file-scope';
import { resolveStorageNamespacePath } from './group-path';

export type SnapshotEntry = {
  path: string;
  size: number;
  version: string;
  mtimeMs: number;
  sha256: string | null;
  stored?: string;
};

type Snapshot = { id: string; createdAt: string; sourceCreatedAt: string; stats: BackupStatsResponse };
const invalid = () => Err.BadRequest('api.filesInvalidPath');
export const snapshotId = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[\da-f-]{36}$/;

export function pairDirectory(backup: Backup) {
  const directory = resolveStorageNamespacePath('_backups', backup.id);
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (stats && !stats.isDirectory()) throw invalid();
  return directory;
}

export function snapshotDirectory(backup: Backup, id: string) {
  if (!snapshotId.test(id)) throw invalid();
  const directory = childPath(pairDirectory(backup), id);
  if (!lstatSync(directory).isDirectory()) throw invalid();
  return directory;
}

// Only the receiver can create entries inside private generation directories.
// Validate each component individually, before any normalization or joining.
export function snapshotPath(directory: string, relative: string) {
  const parts = relative.split('/');
  if (!['files', 'photos', 'notes'].includes(parts[0]) || parts[1]?.startsWith('_')) throw invalid();
  return parts.reduce(childPath, directory);
}

export async function* snapshotEntries(backup: Backup, id: string, start = 0): AsyncGenerator<SnapshotEntry> {
  const file = path.join(snapshotDirectory(backup, id), 'manifest.ndjson');
  if (!(await fs.lstat(file)).isFile()) throw invalid();
  const input = createReadStream(file, { start });
  try {
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) yield JSON.parse(line);
  } finally {
    input.destroy();
  }
}

export async function listSnapshots(backup: Backup): Promise<Snapshot[]> {
  const directory = pairDirectory(backup);
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const snapshots: Snapshot[] = [];
  for (const id of names
    .filter((name) => snapshotId.test(name))
    .sort()
    .reverse()) {
    const snapshot = path.join(directory, id);
    if (!(await fs.lstat(snapshot)).isDirectory()) throw invalid();
    const file = path.join(snapshot, 'stats.json');
    if (!(await fs.lstat(file)).isFile()) throw invalid();
    const { createdAt, sourceCreatedAt, stats } = JSON.parse(await fs.readFile(file, 'utf8'));
    snapshots.push({ id, createdAt, sourceCreatedAt, stats });
  }
  return snapshots;
}

// One latest generation plus the newest *previous* generation in each UTC
// bucket. A second run today must not immediately replace today's only copy.
export function expiredSnapshots(backups: Snapshot[], policy: Pick<Backup, 'daily' | 'weekly' | 'monthly'>) {
  const days = new Set<string>();
  const weeks = new Set<number>();
  const months = new Set<string>();
  return backups.slice(1).filter(({ createdAt }) => {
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
