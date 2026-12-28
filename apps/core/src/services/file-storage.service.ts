import { Injectable } from '@nestjs/common';
import type { FileStorageResponse, FileStorageStats, StorageUsage } from '@repo/shared/server';
import { walkShelf } from '@/common/file-operations';

async function measure(shelfId: string, trash = false): Promise<StorageUsage> {
  const usage = { bytes: 0, count: 0 };
  for await (const { stats } of walkShelf(shelfId, { trash })) {
    if (stats.isDirectory()) continue;
    usage.count++;
    usage.bytes += stats.size;
  }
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

  // Opening or refreshing Overview only reads memory. A manual scan reconciles external edits.
  cached(shelfIds: string[]): FileStorageResponse {
    const result: FileStorageStats[] = [];
    for (const id of shelfIds) {
      const data = this.snapshots.get(id)?.data;
      if (!data) return { shelves: null };
      result.push(data);
    }
    return { shelves: result };
  }

  async refresh(shelfIds: string[]): Promise<FileStorageResponse> {
    const started = Date.now();
    for (const id of shelfIds) {
      // Another request may have finished this shelf while we measured earlier ones.
      if ((this.snapshots.get(id)?.data?.measuredAt ?? 0) > started) continue;
      await this.refreshShelf(id);
    }
    return this.cached(shelfIds);
  }

  private async refreshShelf(shelfId: string) {
    const snapshot = this.snapshots.get(shelfId) ?? {};
    if (snapshot.reading) return snapshot.reading;
    this.snapshots.set(shelfId, snapshot);
    snapshot.reading = this.measureShelf(shelfId);
    try {
      snapshot.data = await snapshot.reading;
    } finally {
      snapshot.reading = undefined;
      if (snapshot.invalidated || !snapshot.data) this.snapshots.delete(shelfId);
    }
  }

  private async measureShelf(shelfId: string): Promise<FileStorageStats> {
    const files = await measure(shelfId);
    const trash = await measure(shelfId, true);
    return { shelfId, files, trash, measuredAt: Date.now() };
  }

  hasSnapshot() {
    return this.snapshots.size > 0;
  }

  // Apply known changes without a new walk. Folder moves and concurrent scans have no reliable delta.
  change(shelfId: string, files?: StorageUsage, trash?: StorageUsage) {
    const cached = this.snapshots.get(shelfId);
    if (!cached) return;
    if (cached.reading) {
      // Keep concurrent readers on this walk, but don't cache potentially inconsistent counts.
      cached.invalidated = true;
      cached.data = undefined;
      return;
    }
    if (!cached.data || (!files && !trash)) {
      this.snapshots.delete(shelfId);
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
      if (usage.count < 0 || usage.bytes < 0) this.snapshots.delete(shelfId);
    }
  }
}
