import { isNonNegativeSafeInteger, isRecord } from '@repo/shared/common';
import { Prisma, type Backup } from '@repo/shared/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BackupPeerError } from './backup-peer';
import { purge } from './file-operations';
import { childPath, FileScope, type FileEntry } from './file-scope';
import type { PrismaService } from './prisma.service';
import { resolveStorageNamespacePath } from './shelf-path';
import { ignoreMissing } from './utils';

// A portable charge for directory entries (including each hard link), plus
// rounded data once per inode. statfs independently guards actual allocations.
export const entryBytes = 4096;
export const dataBytes = (size: number) => Math.ceil(size / entryBytes) * entryBytes;
export const accountingError = () => new BackupPeerError('api.backup.accounting');

export interface SpaceLease extends Disposable {
  check: (bytes: number, spend?: boolean) => void;
}

type Write = { paths: string[] } | { file: string; before: number; after: number };

function updateUsage(prisma: PrismaService, backup: Backup, data: Prisma.BackupUpdateInput) {
  return prisma.backup.update({ where: { id: backup.id }, data: { ...data, updatedAt: backup.updatedAt } });
}

// Each pair has at most one interrupted operation. Probe only that append
// or manifest page. An interrupted recursive removal needs an explicit scan.
export async function reconcileWrite(prisma: PrismaService, backup: Backup) {
  try {
    return await reconcileReservation(prisma, backup);
  } catch (error) {
    // Keep an unreadable disk retryable. An inconsistent journal requires a recount.
    if (!(error instanceof BackupPeerError)) throw new BackupPeerError('api.backup.spaceUnavailable');
    if (backup.reservedBytes)
      await updateUsage(prisma, backup, {
        pendingWrite: 'uncertain',
        reservedBytes: 0,
        temporaryBytes: { increment: backup.reservedBytes },
      });
    throw error;
  }
}

async function reconcileReservation(prisma: PrismaService, backup: Backup) {
  const write = backup.pendingWrite;
  if (!write && !backup.reservedBytes) return backup;
  if (!isRecord(write)) throw accountingError();
  const directory = resolveStorageNamespacePath('_backups', backup.id);
  if (!(await fs.lstat(directory)).isDirectory()) throw accountingError();
  const inspect = (name: string) =>
    fs.lstat(name.split('/').reduce((dir, part) => childPath(dir, part), directory)).catch(ignoreMissing);
  let charge = 0;
  if (Array.isArray(write.paths)) {
    for (const name of write.paths) {
      if (typeof name !== 'string') throw accountingError();
      const entry = await inspect(name);
      if (entry?.isSymbolicLink()) throw accountingError();
      if (entry) charge += entryBytes;
    }
  } else {
    const { file, before, after } = write;
    if (
      typeof file !== 'string' ||
      (before !== -1 && !isNonNegativeSafeInteger(before)) ||
      !isNonNegativeSafeInteger(after)
    )
      throw accountingError();
    const entry = await inspect(file);
    if (!entry && before !== -1) throw accountingError();
    if (entry) {
      if (!entry.isFile() || entry.size < before || entry.size > after) throw accountingError();
      charge = dataBytes(entry.size) - (before < 0 ? -entryBytes : dataBytes(before));
    }
  }
  if (!isNonNegativeSafeInteger(charge) || charge > backup.reservedBytes) throw accountingError();
  return settle(prisma, backup, charge);
}

function settle(prisma: PrismaService, backup: Backup, charge: number) {
  return updateUsage(prisma, backup, {
    temporaryBytes: { increment: charge },
    reservedBytes: 0,
    pendingWrite: Prisma.DbNull,
  });
}

export class TransferUsage {
  publishing = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly backup: Backup,
    private readonly directory: string,
    public lease: SpaceLease
  ) {}

  private relative(file: string) {
    return path.relative(this.directory, file).split(path.sep).join('/');
  }

  private async write(intent: Write, charge: number, operation: () => Promise<void>) {
    if (!isNonNegativeSafeInteger(charge)) throw accountingError();
    this.lease.check(charge, true);
    if (!charge) return operation();
    const reserved = await updateUsage(this.prisma, this.backup, { reservedBytes: charge, pendingWrite: intent });
    try {
      await operation();
    } catch (error) {
      await reconcileWrite(this.prisma, reserved);
      throw error;
    }
    await settle(this.prisma, this.backup, charge);
  }

  async entries(paths: string[], operation: () => Promise<void>, publish = true) {
    const charge = entryBytes * paths.length;
    await this.write({ paths: paths.map((file) => this.relative(file)) }, charge, operation);
    if (publish) this.publishing += charge;
  }

  async append(file: string, bytes: string | Buffer, exclusive = false) {
    const stat = await fs.lstat(file).catch(ignoreMissing);
    if (stat && (exclusive || !stat.isFile() || stat.nlink !== 1)) throw accountingError();
    const before = stat?.size ?? -1;
    const after = (stat?.size ?? 0) + Buffer.byteLength(bytes);
    const charge = dataBytes(after) - (stat ? dataBytes(stat.size) : -entryBytes);
    await this.write({ file: this.relative(file), before, after }, charge, () =>
      fs.appendFile(file, bytes, { flag: stat ? 'a' : 'wx' })
    );
    if (path.basename(path.dirname(file)) === '.pending') this.publishing += charge;
  }

  remove(file: string) {
    return purgeBackup(this.prisma, this.backup, path.dirname(file), path.basename(file), 'temporaryBytes');
  }
}

// Reuse the deletion walk. Only the last unlink frees the data allocation.
// The marker survives process loss between an unlink and its database credit.
export async function purgeBackup(
  prisma: PrismaService,
  backup: Backup,
  directory: string | FileEntry,
  name: string,
  bucket: 'committedBytes' | 'temporaryBytes',
  budget = { remaining: Infinity }
) {
  if (
    !(await fs.lstat(childPath(typeof directory === 'string' ? directory : directory.path, name)).catch(ignoreMissing))
  )
    return;
  using scope = typeof directory === 'string' ? new FileScope(directory) : undefined;
  const parent = typeof directory === 'string' ? scope!.root() : directory;
  let released = 0;
  const batch = {
    remaining: budget.remaining,
    removed: (stat: import('node:fs').Stats) => {
      released += entryBytes + (stat.isFile() && stat.nlink === 1 ? dataBytes(stat.size) : 0);
    },
  };
  // An admin can finish an already confirmed deletion even if a crash lost
  // its credit. Keep the uncertain marker until the explicit recount.
  if (backup.pendingWrite && backup.pendingDeletion) return purge(parent, name, budget);
  if (backup.pendingWrite || backup.reservedBytes) throw accountingError();
  const current = await updateUsage(prisma, backup, { pendingWrite: 'purge' });
  let uncertain: boolean;
  try {
    await purge(parent, name, batch);
  } finally {
    budget.remaining = batch.remaining;
    uncertain = released > current[bucket] || current.reservedBytes > 0;
    await updateUsage(
      prisma,
      backup,
      uncertain ? { pendingWrite: 'uncertain' } : { [bucket]: { decrement: released }, pendingWrite: Prisma.DbNull }
    );
  }
  if (uncertain) throw accountingError();
}
