import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { BackupStorageStats, StorageUsage } from '@repo/shared/common';
import fs from 'node:fs/promises';
import { invalidPath } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { childPath, FileScope, holdChild, type FileEntry } from '@/common/file-scope';
import { PrismaService } from '@/common/prisma.service';
import { ignoreMissing } from '@/common/utils';

async function measure(pairs: { id: string }[], signal: AbortSignal): Promise<StorageUsage> {
  const usage = { bytes: 0, count: 0 };
  const linked = new Set<string>();

  async function walk(parent: FileEntry, snapshots = false) {
    for await (const entry of await fs.opendir(parent.path)) {
      signal.throwIfAborted();
      // Like listSnapshots, include damaged copies but skip .pending, .parts and .removing.
      if (snapshots && entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        await using handles = new AsyncDisposableStack();
        const directory = await holdChild(handles, parent, entry.name, { required: true });
        if (!directory?.stats.isDirectory()) throw invalidPath();
        await walk(directory);
        continue;
      }
      const file = await fs.lstat(childPath(parent.path, entry.name), { bigint: true });
      if (!file.isFile()) throw invalidPath();
      if (file.nlink > 1n) {
        const key = `${file.dev}:${file.ino}`;
        if (linked.has(key)) continue;
        linked.add(key);
      }
      usage.count++;
      usage.bytes += Number(file.size);
    }
  }

  // Only an absent backup tree on an available mount means zero.
  using scope = new FileScope(environment.storagePath);
  const root = scope.root();
  if (!(await fs.lstat(childPath(root.path, '_backups')).catch(ignoreMissing))) return usage;
  const backups = scope.child(root, '_backups');
  if (!backups.stats.isDirectory()) throw invalidPath();
  for (const { id } of pairs) {
    signal.throwIfAborted();
    if (!(await fs.lstat(childPath(backups.path, id)).catch(ignoreMissing))) continue;
    using pair = new FileScope();
    const directory = pair.child(backups, id);
    if (!directory.stats.isDirectory()) throw invalidPath();
    await walk(directory, true);
  }
  return usage;
}

@Injectable()
export class BackupStorageService implements OnModuleDestroy {
  private result: BackupStorageStats = { status: 'unmeasured', usage: null };
  private scan?: { controller: AbortController; done: Promise<void> };
  private writers = 0;

  constructor(private readonly prisma: PrismaService) {}

  private stopScan() {
    this.scan?.controller.abort();
    return this.scan?.done;
  }

  onModuleDestroy() {
    return this.stopScan();
  }

  // Publication, retention and removal take priority over a read. Release pinned
  // directories before renaming them on Windows, even when multiple pairs commit.
  async change<T>(write: () => Promise<T>) {
    this.writers++;
    if (this.result.status !== 'unmeasured') this.markStale();
    try {
      await this.stopScan();
      return await write();
    } finally {
      this.writers--;
    }
  }

  read() {
    return this.result;
  }

  private markStale() {
    const { usage } = this.result;
    this.result = usage ? { status: 'stale', usage } : { status: 'unavailable', usage: null };
  }

  refresh() {
    if (this.writers) return this.markStale();
    if (this.scan) return;
    this.result = { status: 'calculating', usage: this.result.usage };
    const controller = new AbortController();
    const done = this.calculate(controller.signal).finally(() => {
      this.scan = undefined;
    });
    this.scan = { controller, done };
  }

  private async calculate(signal: AbortSignal) {
    try {
      const pairs = await this.prisma.backup.findMany({ where: { direction: 'incoming' }, select: { id: true } });
      signal.throwIfAborted();
      const usage = await measure(pairs, signal);
      if (!signal.aborted) this.result = { status: 'ready', usage: { ...usage, measuredAt: Date.now() } };
    } catch {
      if (!signal.aborted) this.markStale();
    }
  }
}
