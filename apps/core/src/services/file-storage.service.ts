import { Injectable } from '@nestjs/common';
import type { FileStorageStats, StorageUsage } from '@repo/shared/server';
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveFileTrashPath, resolveGroupPathAsync } from '@/common/group-path';

// Files can also change outside SpaceSilo. Reconcile on demand, never on a background timer.
const MAX_AGE = 15 * 60_000;

async function measure(root: string): Promise<StorageUsage> {
  const usage = { bytes: 0, count: 0 };
  const directories = [root];
  const batch: string[] = [];
  async function addFile(path: string) {
    try {
      const stat = await lstat(path);
      if (stat.isFile()) {
        usage.count++;
        usage.bytes += stat.size;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  while (directories.length) {
    const directory = directories.pop()!;
    try {
      if (directory !== root && !(await lstat(directory)).isDirectory()) continue;
      for await (const entry of await opendir(directory)) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) directories.push(path);
        if (!entry.isFile()) continue;
        batch.push(path);
        if (batch.length === 8) await Promise.all(batch.splice(0).map(addFile));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  await Promise.all(batch.map(addFile));
  return usage;
}

type Snapshot = {
  data?: FileStorageStats;
  expires: number;
  reading?: Promise<FileStorageStats>;
  invalidated?: boolean;
};

@Injectable()
export class FileStorageService {
  private readonly snapshots = new Map<string, Snapshot>();

  async read(groupIds: string[]) {
    const result: FileStorageStats[] = [];
    for (const id of groupIds) {
      result.push(await this.group(id));
    }
    return result;
  }

  private async group(groupId: string): Promise<FileStorageStats> {
    const cached = this.snapshots.get(groupId);
    if (cached?.reading) return cached.reading;
    if (cached?.data && cached.expires > Date.now()) return cached.data;

    const snapshot: Snapshot = { expires: 0 };
    this.snapshots.set(groupId, snapshot);
    snapshot.reading = this.measureGroup(groupId);
    try {
      snapshot.data = await snapshot.reading;
      snapshot.expires = Date.now() + MAX_AGE;
      return snapshot.data;
    } finally {
      snapshot.reading = undefined;
      if (snapshot.invalidated || !snapshot.data) this.snapshots.delete(groupId);
    }
  }

  private async measureGroup(groupId: string): Promise<FileStorageStats> {
    const files = await measure(await resolveGroupPathAsync(groupId));
    const trash = await measure(resolveFileTrashPath(groupId));
    return { groupId, files, trash };
  }

  hasSnapshot(groupId: string) {
    const cached = this.snapshots.get(groupId);
    return !!cached?.data && cached.expires > Date.now();
  }

  // Apply known changes without a new walk. Folder moves and concurrent scans have no reliable delta.
  change(groupId: string, files?: StorageUsage, trash?: StorageUsage) {
    const cached = this.snapshots.get(groupId);
    if (!cached) return;
    if (cached.reading) {
      // Keep concurrent readers on this walk, but don't cache potentially inconsistent counts.
      cached.invalidated = true;
      return;
    }
    if (!cached.data || (!files && !trash)) {
      this.snapshots.delete(groupId);
      return;
    }
    for (const [kind, delta] of [
      ['files', files],
      ['trash', trash],
    ] as const) {
      if (!delta) continue;
      const usage = cached.data[kind];
      usage.count += delta.count;
      usage.bytes += delta.bytes;
      if (usage.count < 0 || usage.bytes < 0) this.snapshots.delete(groupId);
    }
  }
}
