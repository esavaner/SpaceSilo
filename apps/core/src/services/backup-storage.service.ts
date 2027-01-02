import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { removesLastComplete, type BackupStorageStats, type StorageUsage } from '@repo/shared/common';
import { Prisma, type Backup, type DeleteBackupDataRequest } from '@repo/shared/server';
import fs from 'node:fs/promises';
import { Err, invalidPath } from '@/common/api-message';
import { transferExpiry } from '@/common/backup-snapshot-receiver';
import { completeTimes, snapshotDate, snapshotInventory, snapshotRevision } from '@/common/backup-snapshot-store';
import { environment } from '@/common/env.validation';
import { purge } from '@/common/file-operations';
import { assertSameEntry, childPath, FileScope, holdChild, type FileEntry } from '@/common/file-scope';
import { PrismaService } from '@/common/prisma.service';
import { ignoreMissing } from '@/common/utils';

async function directory(scope: FileScope, parent: FileEntry, name: string) {
  if (!(await fs.lstat(childPath(parent.path, name)).catch(ignoreMissing))) return;
  const entry = scope.child(parent, name);
  if (!entry.stats.isDirectory()) throw invalidPath();
  return entry;
}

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
  const backups = await directory(scope, root, '_backups');
  if (!backups) return usage;
  for (const { id } of pairs) {
    signal.throwIfAborted();
    using pair = new FileScope();
    const entry = await directory(pair, backups, id);
    if (entry) await walk(entry, true);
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

  // The runner excludes live transfers and holds the pair through each batch.
  // Temporary files are outside the measured snapshot set, even when linked.
  async cleanupTransfers(id: string) {
    using scope = new FileScope(environment.storagePath);
    const root = scope.root();
    const backups = await directory(scope, root, '_backups');
    const pair = backups && (await directory(scope, backups, id));
    if (!pair) return;

    const budget = { remaining: 512 };
    const removing = '.removing';
    await purge(pair, removing, budget);
    if (!budget.remaining) return;

    const expired: string[] = [];
    const cutoff = Date.now() - transferExpiry;
    for (const name of ['.parts', '.pending']) {
      using check = new FileScope();
      const entry = await directory(check, pair, name);
      if (!entry) continue;
      // One transfer owns both trees. A recent begin protects reused chunks.
      if (entry.stats.mtimeMs > cutoff) return;
      expired.push(name);
    }
    for (const name of expired) {
      // Detach before deleting. An interruption or a batch boundary must
      // neither reset the inactivity clock nor mix old files with a new run.
      await fs.rename(childPath(pair.path, name), childPath(pair.path, removing));
      await purge(pair, removing, budget);
      if (!budget.remaining) return;
    }
  }

  // The caller holds the pair lock through validation, removal and finalization.
  async deleteData(backup: Backup, { revision, confirmLastComplete }: DeleteBackupDataRequest, snapshot?: string) {
    if (snapshot !== undefined && !snapshotDate(snapshot)) throw invalidPath();
    if (!snapshot && !backup.unlinked) throw Err.Conflict('api.backup.unlinkFirst');
    if (backup.frozen) throw Err.Conflict('api.backup.frozen');
    const { id, pendingDeletion } = backup;
    if (await this.prisma.recoveryGrant.findFirst({ where: { backupId: id, held: true, snapshot } }))
      throw Err.Conflict('api.backup.recovering');
    const target = snapshot ?? 'all';
    if (pendingDeletion && pendingDeletion !== target) throw Err.Conflict('api.backup.changed');

    // Close the target handle before removal on Windows, but pin the parent
    // through the last unlink. A missing pair is safe only on available storage.
    using scope = new FileScope(environment.storagePath);
    const root = scope.root();
    const backups = await directory(scope, root, '_backups');
    const parent = backups && snapshot ? await directory(scope, backups, id) : backups;
    const name = snapshot ?? id;
    if (parent) {
      using check = new FileScope();
      await directory(check, parent, name);
    }

    if (!pendingDeletion) {
      const snapshots = await snapshotInventory(this.prisma, backup);
      const selected = snapshots.find((item) => item.id === snapshot);
      if (snapshot ? selected?.pinned : snapshots.some((item) => item.pinned)) throw Err.Conflict('api.backup.pinned');
      if (snapshot ? selected?.holdUntil : snapshots.some((item) => item.holdUntil))
        throw Err.Conflict('api.backup.held');
      if (snapshot && !selected) return;
      if (selected?.damage === 'identifier') throw Err.Conflict('api.backup.damaged');
      if (revision !== snapshotRevision(backup, snapshots)) throw Err.Conflict('api.backup.changed');
      if (!confirmLastComplete && removesLastComplete(snapshots, snapshot))
        throw Err.Conflict('api.backup.lastComplete');
      const latest = snapshot ? snapshots.find((item) => !item.damage && item.id !== snapshot) : undefined;
      const date = latest?.createdAt ? new Date(latest.createdAt) : null;
      // Hide the target from restore, hard-link reuse and retention even after a crash.
      await this.prisma.backup.update({
        where: { id },
        data: {
          pendingDeletion: target,
          lastCapturedAt: latest?.sourceCreatedAt ? new Date(latest.sourceCreatedAt) : null,
          ...completeTimes(snapshot ? snapshots.filter((item) => item.id !== snapshot) : []),
          ...(target === backup.lastPublication && { lastPublication: null }),
          lastStats: latest?.stats ?? Prisma.DbNull,
          ...(!latest || latest !== snapshots[0] ? { lastRunAt: date, lastSuccessAt: date } : {}),
        },
      });
    }
    await this.change(async () => {
      // purge unlinks hard-linked leaves without following links or crossing mounts.
      if (parent) {
        await purge(parent, name);
        if (await fs.lstat(childPath(parent.path, name)).catch(ignoreMissing)) throw invalidPath();
      }
      assertSameEntry(root.stats, await fs.lstat(environment.storagePath));
      if (snapshot) await this.prisma.backup.update({ where: { id }, data: { pendingDeletion: null } });
      else await this.prisma.backup.delete({ where: { id } });
    });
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
