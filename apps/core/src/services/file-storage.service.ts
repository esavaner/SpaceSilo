import { Injectable } from '@nestjs/common';
import type { FileStorageResponse, FileStorageStats, StorageUsage } from '@repo/shared/server';
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveFileTrashPath, resolveGroupPathAsync } from '@/common/group-path';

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
  reading?: Promise<FileStorageStats>;
  invalidated?: boolean;
};

@Injectable()
export class FileStorageService {
  private readonly snapshots = new Map<string, Snapshot>();

  // Opening Overview only reads memory. External edits are reconciled on explicit refresh.
  cached(groupIds: string[]): FileStorageResponse {
    const result: FileStorageStats[] = [];
    for (const id of groupIds) {
      const data = this.snapshots.get(id)?.data;
      if (!data) return { groups: null };
      result.push(data);
    }
    return { groups: result };
  }

  async refresh(groupIds: string[]): Promise<FileStorageResponse> {
    const started = Date.now();
    for (const id of groupIds) {
      // Another request may have finished this group while we measured earlier ones.
      if ((this.snapshots.get(id)?.data?.measuredAt ?? 0) > started) continue;
      await this.refreshGroup(id);
    }
    return this.cached(groupIds);
  }

  private async refreshGroup(groupId: string) {
    const snapshot = this.snapshots.get(groupId) ?? {};
    if (snapshot.reading) return snapshot.reading;
    this.snapshots.set(groupId, snapshot);
    snapshot.reading = this.measureGroup(groupId);
    try {
      snapshot.data = await snapshot.reading;
    } finally {
      snapshot.reading = undefined;
      if (snapshot.invalidated || !snapshot.data) this.snapshots.delete(groupId);
    }
  }

  private async measureGroup(groupId: string): Promise<FileStorageStats> {
    const files = await measure(await resolveGroupPathAsync(groupId));
    const trash = await measure(resolveFileTrashPath(groupId));
    return { groupId, files, trash, measuredAt: Date.now() };
  }

  hasSnapshot(groupId?: string) {
    return groupId === undefined ? this.snapshots.size > 0 : !!this.snapshots.get(groupId)?.data;
  }

  // Apply known changes without a new walk. Folder moves and concurrent scans have no reliable delta.
  change(groupId: string, files?: StorageUsage, trash?: StorageUsage) {
    const cached = this.snapshots.get(groupId);
    if (!cached) return;
    if (cached.reading) {
      // Keep concurrent readers on this walk, but don't cache potentially inconsistent counts.
      cached.invalidated = true;
      cached.data = undefined;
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
