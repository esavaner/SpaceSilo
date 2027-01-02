import {
  DAY_MS,
  isNonNegativeSafeInteger,
  isRecord,
  isSha256,
  selectedBackupCategories,
  transferChunkSize,
  type BackupScope,
} from '@repo/shared/common';
import type { Backup, BackupStatsResponse } from '@repo/shared/server';
import { createHash, hash, randomUUID, type Hash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { invalidCopy } from './api-message';
import { backupStats } from './backup-config';
import { accountingError, dataBytes, entryBytes, purgeBackup, TransferUsage, type SpaceLease } from './backup-usage';
import { exportVersion, verifyRecovery, type RecoverySummary } from './backup-recovery';
import type { PrismaService } from './prisma.service';
import {
  comparePaths,
  countFile,
  emptyStats,
  snapshotDigestEntry,
  snapshotPageSize,
  snapshotPath,
  type SnapshotEntry,
} from './backup-manifest';
import { environment } from './env.validation';
import { ignoreMissing } from './utils';
import {
  inspectSnapshot,
  completeTimes,
  listSnapshots,
  pairDirectory,
  pruneSnapshots,
  rememberRecovery,
  snapshotDate,
  snapshotDirectory,
  snapshotEntries,
  validSnapshotDate,
  type SnapshotArchive,
} from './backup-snapshot-store';

const activityInterval = 30 * 60_000;
// Allow for the last unrecorded interval on a crash.
export const transferExpiry = 7 * DAY_MS + activityInterval;

async function storedVersion(file: string, local = false) {
  const stats = await fs.lstat(file, { bigint: true });
  if (!stats.isFile()) throw invalidCopy();
  // Creating another hard link changes ctime even when content is unchanged.
  // Linux can assign a different device number when a registered drive returns.
  return [local ? 'drive' : stats.dev, stats.ino, stats.birthtimeNs, stats.size, stats.mtimeNs].join(':');
}

export async function retainedFile(
  previous: string,
  prior: SnapshotEntry | undefined,
  entry: Pick<SnapshotEntry, 'path' | 'version' | 'size'>,
  local: boolean
) {
  if (
    !prior ||
    prior.path !== entry.path ||
    prior.version !== entry.version ||
    prior.size !== entry.size ||
    !isSha256(prior.sha256)
  )
    return;
  const file = snapshotPath(previous, prior.path);
  if (local) {
    let parent = previous;
    for (const name of prior.path.split('/').slice(0, -1)) {
      parent = path.join(parent, name);
      if (!(await fs.lstat(parent)).isDirectory()) throw invalidCopy();
    }
  }
  const current = await storedVersion(file, local).catch(ignoreMissing);
  if (current && prior.stored === current) return { file, stored: current, sha256: prior.sha256 };
}

export function partName({ path, version, size }: Pick<SnapshotEntry, 'path' | 'version' | 'size'>) {
  return hash('sha256', JSON.stringify([path, version, size]));
}

async function partialSize(file: string, usage?: TransferUsage) {
  const stats = await fs.lstat(file).catch(ignoreMissing);
  if (!stats) return 0;
  if (!stats.isFile()) throw invalidCopy();
  if (stats.nlink === 1) return stats.size;
  // A restart after publication but before cleanup left a link into a
  // committed generation. Never open that inode for writing.
  if (usage) await usage.remove(file);
  else await fs.unlink(file).catch(ignoreMissing);
  return 0;
}

type Pending = { entry: SnapshotEntry; file: string; offset: number };
type Verification = { sha256: string; hash: Hash; offset: number };

// Peer calls are serialized per pair. Only one manifest page lives in memory.
// Incomplete bytes survive a restart and are keyed by both path and revision.
export class Incoming {
  usage?: TransferUsage;
  readonly id = randomUUID();
  readonly expiry?: NodeJS.Timeout;
  readonly stats = emptyStats();
  readonly directory: string;
  readonly staging: string;
  readonly parts: string;
  private readonly digest = createHash('sha256');
  private readonly manifestHash = createHash('sha256');
  private readonly categories: Set<string>;
  private readonly roots = new Set<string>();
  private readonly pending: Pending[] = [];
  private readonly page: SnapshotEntry[] = [];
  private cursor = 0;
  private lastPath = '';
  private verification?: Verification;
  private lastActivity = 0;
  private recovery?: RecoverySummary;
  private checking?: ReturnType<typeof verifyRecovery>;
  private verifiedVersion?: Awaited<ReturnType<typeof exportVersion>>;

  constructor(
    private readonly backup: SnapshotArchive & BackupScope & { sourceServerLabel: string; updatedAt?: Date },
    private readonly sourceCreatedAt: string,
    private readonly previous?: string,
    private readonly complete?: ReturnType<typeof completeTimes>
  ) {
    this.categories = new Set(selectedBackupCategories(backup));
    this.directory = pairDirectory(backup);
    this.staging = path.join(this.directory, '.pending');
    this.parts = path.join(this.directory, '.parts');
    if (!backup.driveRoot)
      this.expiry = setTimeout(() => void forgetSnapshot(backup.id).catch(() => {}), activityInterval).unref();
  }

  matches(backup: Backup) {
    // The receiver updates this record on edit, confirmation or unlink.
    return !backup.pending && !backup.unlinked && this.backup.updatedAt?.getTime() === backup.updatedAt.getTime();
  }

  async refresh() {
    if (!this.expiry) return;
    this.expiry.refresh();
    // Appends and verification don't update directory times. File mtimes can
    // belong to the source, and verified files may already have other links.
    const now = Date.now();
    if (now - this.lastActivity < activityInterval) return;
    const date = new Date(now);
    await fs.utimes(this.parts, date, date);
    this.lastActivity = now;
  }

  async start() {
    if (!this.backup.driveRoot) {
      if (!(await fs.lstat(environment.storagePath)).isDirectory()) throw invalidCopy();
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    }
    if (this.backup.driveRoot) {
      if (!(await fs.lstat(this.parts).catch(ignoreMissing))) await fs.mkdir(this.parts);
    } else if (this.usage && !(await fs.lstat(this.parts).catch(ignoreMissing))) {
      await this.usage.entries([this.parts], () => fs.mkdir(this.parts), false);
    } else await fs.mkdir(this.parts, { recursive: true });
    if (!(await fs.lstat(this.parts)).isDirectory()) throw invalidCopy();
    // Keep resumed bytes protected even if rebuilding staging is interrupted.
    await this.refresh();
    if (this.usage) await this.usage.remove(this.staging);
    else await fs.rm(this.staging, { recursive: true, force: true });
    // Fail before requesting any payload if the mount cannot retain hard links.
    const manifest = path.join(this.staging, 'manifest.ndjson');
    const probe = path.join(this.staging, '.probe');
    const create = async () => {
      await fs.mkdir(this.staging);
      await fs.writeFile(manifest, '', { flag: 'wx' });
    };
    if (this.usage) await this.usage.entries([this.staging, manifest], create);
    else await create();
    await fs.link(manifest, probe);
    await fs.unlink(probe);
  }

  private async flush() {
    if (this.pending.length) throw invalidCopy();
    if (!this.page.length) return;
    let lines = '';
    for (const entry of this.page) {
      this.digest.update(snapshotDigestEntry(entry, entry.sha256));
      lines += JSON.stringify(entry) + '\n';
    }
    const file = path.join(this.staging, 'manifest.ndjson');
    if (this.usage) await this.usage.append(file, lines);
    else await fs.appendFile(file, lines);
    this.manifestHash.update(lines);
    this.page.length = 0;
  }

  private parse(value: unknown): SnapshotEntry {
    if (!isRecord(value)) throw invalidCopy();
    const { path, size, version, mtimeMs, directory } = value;
    if (
      typeof path !== 'string' ||
      !isNonNegativeSafeInteger(size) ||
      typeof mtimeMs !== 'number' ||
      !Number.isFinite(mtimeMs) ||
      !isSha256(version) ||
      typeof directory !== 'boolean' ||
      (directory && size !== 0) ||
      comparePaths(path, this.lastPath) <= 0
    )
      throw invalidCopy();
    const [root, child] = path.split('/');
    if (!this.categories.has(root)) throw invalidCopy();
    if (!child) {
      if (!directory) throw invalidCopy();
      this.roots.add(root);
    }
    this.lastPath = path;
    return { path, size, version, mtimeMs, sha256: directory ? null : '' };
  }

  async plan(entries: unknown, signal?: AbortSignal) {
    if (this.recovery || this.checking) throw invalidCopy();
    if (!Array.isArray(entries) || !entries.length || entries.length > snapshotPageSize) throw invalidCopy();
    await this.flush();
    const replies: (number | string | null)[] = [];
    const targets: { target: string; source?: string }[] = [];
    let needed = 0;
    const previous = this.previous && snapshotDirectory(this.backup, this.previous);
    const iterator = this.previous ? snapshotEntries(this.backup, this.previous, this.cursor) : undefined;
    try {
      let prior = (await iterator?.next())?.value;
      for (const item of entries) {
        signal?.throwIfAborted();
        const entry = this.parse(item);
        const target = snapshotPath(this.staging, entry.path);
        this.page.push(entry);
        if (entry.sha256 === null) {
          targets.push({ target });
          replies.push(null);
          continue;
        }
        countFile(this.stats, entry);
        while (prior && comparePaths(prior.path, entry.path) < 0) {
          signal?.throwIfAborted();
          this.cursor += Buffer.byteLength(JSON.stringify(prior)) + 1;
          prior = (await iterator?.next())?.value;
        }
        const retained = previous && (await retainedFile(previous, prior, entry, !!this.backup.driveRoot));
        if (retained) {
          targets.push({ target, source: retained.file });
          entry.stored = retained.stored;
          entry.sha256 = retained.sha256;
          replies.push(entry.sha256);
          continue;
        }
        const file = path.join(this.parts, partName(entry));
        let offset = await partialSize(file, this.usage);
        if (offset > entry.size) {
          if (this.usage) await this.usage.remove(file);
          else await fs.unlink(file);
          offset = 0;
        }
        this.pending.push({ entry, file, offset });
        needed += dataBytes(entry.size) - dataBytes(offset) + (offset ? 1 : 2) * entryBytes;
        replies.push(offset);
      }
    } finally {
      await iterator?.return(undefined);
    }
    const create = async () => {
      for (const { target, source } of targets) {
        signal?.throwIfAborted();
        if (source) await fs.link(source, target);
        else await fs.mkdir(target);
      }
    };
    if (this.usage) {
      this.usage.lease.check(needed + targets.length * entryBytes);
      await this.usage.entries(
        targets.map((item) => item.target),
        create
      );
    } else await create();
    return replies;
  }

  async write(data: Record<string, unknown>, bytes: Buffer, signal?: AbortSignal) {
    const current = this.pending[0];
    if (
      !current ||
      this.verification ||
      current.entry.path !== data.path ||
      current.offset !== data.offset ||
      bytes.length > transferChunkSize
    )
      throw invalidCopy();
    const { file, offset, entry } = current;
    const next = offset + bytes.length;
    if (next > entry.size || (next !== entry.size && (!bytes.length || data.sha256 !== undefined))) throw invalidCopy();
    if ((await partialSize(file, this.usage)) !== offset) throw invalidCopy();
    if (this.usage) await this.usage.append(file, bytes);
    else await fs.appendFile(file, bytes);
    current.offset = next;
    if (next < entry.size) return false;
    if (!isSha256(data.sha256)) throw invalidCopy();
    this.verification = { sha256: data.sha256, hash: createHash('sha256'), offset: 0 };
    return this.verify(signal);
  }

  async verify(signal?: AbortSignal) {
    const verification = this.verification;
    if (!verification) throw invalidCopy();
    const { entry, file } = this.pending[0];
    // Read the received bytes back from disk, including any previous partial.
    // Yield a signed progress response before the peer's request deadline.
    const until = Date.now() + 30_000;
    {
      await using handle = await fs.open(file, 'r');
      const buffer = Buffer.allocUnsafe(Math.min(entry.size, transferChunkSize));
      while (verification.offset < entry.size) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, verification.offset);
        if (!bytesRead) throw invalidCopy();
        verification.hash.update(buffer.subarray(0, bytesRead));
        verification.offset += bytesRead;
        if (Date.now() > until) return false;
      }
    }
    if (
      verification.hash.digest('hex') !== verification.sha256 ||
      (await partialSize(file, this.usage)) !== entry.size
    ) {
      if (this.usage) await this.usage.remove(file);
      else await fs.unlink(file);
      throw invalidCopy();
    }
    const modified = new Date(entry.mtimeMs);
    await fs.utimes(file, modified, modified);
    const target = snapshotPath(this.staging, entry.path);
    if (this.usage) {
      await this.usage.entries([target], () => fs.link(file, target));
      this.usage.publishing += dataBytes(entry.size);
    } else await fs.link(file, target);
    if (this.backup.driveRoot) {
      await using handle = await fs.open(file, 'r+');
      await handle.sync();
    }
    entry.stored = await storedVersion(file, !!this.backup.driveRoot);
    entry.sha256 = verification.sha256;
    this.pending.shift();
    this.verification = undefined;
    return true;
  }

  async appendRecovery(bytes: Buffer) {
    if (!this.backup.entireLibrary || this.lastPath || !bytes.length) throw invalidCopy();
    const file = path.join(this.staging, 'recovery.ndjson');
    if (bytes.length > transferChunkSize) throw invalidCopy();
    if (this.usage) await this.usage.append(file, bytes);
    else await fs.appendFile(file, bytes);
  }

  async prepare(expected: unknown, signal?: AbortSignal) {
    if (!this.backup.entireLibrary || this.recovery || this.roots.size !== 3 || !isSha256(expected))
      throw invalidCopy();
    if (!this.checking) {
      await this.flush();
      this.verifiedVersion = await exportVersion(this.staging);
      this.checking = verifyRecovery(
        this.staging,
        this.sourceCreatedAt,
        expected,
        this.manifestHash.copy().digest('hex'),
        signal
      );
    }
    const step = await this.checking.next(signal);
    if (!step.done) return false;
    this.checking = undefined;
    this.recovery = step.value;
    this.digest.update(this.recovery.sha256);
    return true;
  }

  async close() {
    clearTimeout(this.expiry);
    await this.checking?.[Symbol.asyncDispose]();
  }

  async receive(op: string, data: Record<string, unknown>, bytes: Buffer, signal?: AbortSignal) {
    if (this.id !== data.id) throw invalidCopy();
    switch (op) {
      case 'snapshot.refresh':
        return;
      case 'snapshot.recovery':
        return this.appendRecovery(bytes);
      case 'snapshot.prepare':
        return this.prepare(data.recoverySha256, signal);
      case 'snapshot.plan':
        return this.plan(data.entries, signal);
      case 'snapshot.write':
        return this.write(data, bytes, signal);
      case 'snapshot.verify':
        return this.verify(signal);
      default:
        throw invalidCopy();
    }
  }

  async seal(digest: unknown) {
    await this.flush();
    if (Boolean(this.backup.entireLibrary) !== Boolean(this.recovery)) throw invalidCopy();
    if (this.recovery) {
      if (!this.verifiedVersion || !isDeepStrictEqual(this.verifiedVersion, await exportVersion(this.staging)))
        throw invalidCopy();
      rememberRecovery(this.verifiedVersion.recovery, this.recovery.sha256);
    }
    if (this.roots.size !== this.categories.size || this.digest.digest('hex') !== digest) throw invalidCopy();
    // Keep generation order unambiguous even across a clock adjustment.
    const latest = this.previous && snapshotDate(this.previous);
    const createdAt = new Date(Math.max(Date.now(), latest ? Date.parse(latest) + 1 : 0)).toISOString();
    const id = createdAt.replaceAll(':', '-') + '-' + this.id;
    const metadata = {
      id,
      createdAt,
      sourceCreatedAt: this.sourceCreatedAt,
      stats: this.stats,
      manifestSha256: this.manifestHash.digest('hex'),
      format: 1,
      coverage: this.recovery ? 'complete' : 'partial',
      categories: [...this.categories],
      sourceLabel: this.backup.sourceServerLabel,
      ...(this.recovery && {
        recovery: this.recovery,
        manifestBytes: (await fs.lstat(path.join(this.staging, 'manifest.ndjson'))).size,
        recoveryBytes: (await fs.lstat(path.join(this.staging, 'recovery.ndjson'))).size,
      }),
    };
    const metadataSha256 = hash('sha256', JSON.stringify(metadata));
    const content = JSON.stringify({ ...metadata, metadataSha256 });
    if (Buffer.byteLength(content) > 16 * 1024) throw invalidCopy();
    if (this.usage) await this.usage.append(path.join(this.staging, 'stats.json'), content, true);
    else
      await fs.writeFile(path.join(this.staging, 'stats.json'), content, {
        flag: 'wx',
      });
    if (this.backup.driveRoot && (await fs.readFile(path.join(this.staging, 'stats.json'), 'utf8')) !== content)
      throw invalidCopy();
    return id;
  }

  async commit(prisma: PrismaService, digest: unknown, signal?: AbortSignal) {
    const id = await this.seal(digest);
    // Persist the exact rename target so a restart only has to check this directory.
    const pending = await prisma.backup.update({
      where: { id: this.backup.id },
      data: { pendingPublication: id, publishingBytes: this.usage?.publishing ?? 0 },
    });
    if (pending.publishingBytes > pending.temporaryBytes) {
      await prisma.backup.update({
        where: { id: pending.id },
        data: { pendingPublication: null, publishingBytes: 0, pendingWrite: 'uncertain' },
      });
      throw accountingError();
    }
    signal?.throwIfAborted();
    await fs.rename(this.staging, path.join(this.directory, id));
    const published = await recordPublication(
      prisma,
      pending,
      id,
      this.stats,
      this.sourceCreatedAt,
      this.recovery ? undefined : this.complete
    );
    return receipt(await cleanupSnapshot(prisma, published, signal));
  }
}

async function recordPublication(
  prisma: PrismaService,
  backup: Backup,
  id: string,
  stats: BackupStatsResponse,
  capturedAt: string,
  previousComplete?: ReturnType<typeof completeTimes>
) {
  const finished = new Date(snapshotDate(id)!);
  const captured = new Date(capturedAt);
  return prisma.backup.update({
    where: { id: backup.id, pendingPublication: id },
    data: {
      pendingPublication: null,
      publishingBytes: 0,
      shortfallBytes: null,
      lastError: null,
      ...(backup.publishingBytes && {
        committedBytes: { increment: backup.publishingBytes },
        temporaryBytes: { decrement: backup.publishingBytes },
      }),
      lastPublication: id,
      cleanupPending: true,
      runCount: { increment: 1 },
      lastRunAt: finished,
      lastSuccessAt: finished,
      lastCapturedAt: captured,
      ...(previousComplete ?? { lastCompleteAt: captured, lastCompletePublishedAt: finished }),
      lastStats: stats,
    },
  });
}

export async function recoverPublication(prisma: PrismaService, backup: Backup) {
  const id = backup.pendingPublication;
  if (!id) return backup;
  const directory = pairDirectory(backup);
  if (!snapshotDate(id) || !(await fs.lstat(directory)).isDirectory()) throw invalidCopy();
  if (!(await fs.lstat(path.join(directory, id)).catch(ignoreMissing))) {
    return prisma.backup.update({
      where: { id: backup.id, pendingPublication: id },
      data: { pendingPublication: null, publishingBytes: 0 },
    });
  }
  const snapshot = await inspectSnapshot(directory, id);
  if (snapshot.damage || !snapshot.stats || !snapshot.sourceCreatedAt) throw invalidCopy();
  return recordPublication(
    prisma,
    backup,
    id,
    snapshot.stats,
    snapshot.sourceCreatedAt,
    snapshot.coverage === 'complete' ? undefined : completeTimes(await listSnapshots(backup))
  );
}

// Called under the pair lock. A later interrupted transfer owns its own resumable parts.
export async function cleanupSnapshot(prisma: PrismaService, backup: Backup, signal?: AbortSignal) {
  if (backup.frozen || signal?.aborted) return backup;
  try {
    const directory = pairDirectory(backup);
    if (!(await fs.lstat(path.join(directory, '.pending')).catch(ignoreMissing))) {
      await purgeBackup(prisma, backup, directory, '.parts', 'temporaryBytes');
    }
    const grants = await prisma.recoveryGrant.findMany({
      where: { backupId: backup.id, held: true },
      select: { snapshot: true },
    });
    await pruneSnapshots(prisma, backup, new Set(grants.map((grant) => grant.snapshot)), signal);
    return await prisma.backup.update({ where: { id: backup.id }, data: { cleanupPending: false } });
  } catch {
    return backup;
  }
}

function receipt(backup: Backup) {
  return {
    snapshot: backup.lastPublication,
    stats: backupStats(backup.lastStats),
    cleanupPending: backup.cleanupPending,
    capturedAt: backup.lastCapturedAt?.toISOString(),
    completeAt: backup.lastCompleteAt?.toISOString(),
    completePublishedAt: backup.lastCompletePublishedAt?.toISOString(),
  };
}

const active = new Map<string, Incoming>();

export function receivingSnapshot(backup: Backup) {
  return active.get(backup.id)?.matches(backup) ?? false;
}

export async function refreshDuringRestore(backup: Backup) {
  const incoming = active.get(backup.id);
  if (incoming?.matches(backup)) await incoming.refresh();
}

export async function forgetSnapshot(id: string) {
  const incoming = active.get(id);
  active.delete(id);
  await incoming?.close();
}

export async function receiveSnapshot(
  prisma: PrismaService,
  backup: Backup,
  op: string,
  data: unknown,
  bytes: Buffer,
  signal?: AbortSignal,
  reserveSpace?: () => Promise<SpaceLease>
) {
  signal?.throwIfAborted();
  if (
    backup.pending ||
    backup.frozen ||
    backup.unlinked ||
    !isRecord(data) ||
    (op !== 'snapshot.write' && op !== 'snapshot.recovery' && bytes.length)
  )
    throw invalidCopy();
  if (op === 'snapshot.status') {
    if (typeof data.id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.id)) throw invalidCopy();
    if (backup.lastPublication?.endsWith('-' + data.id)) return receipt(backup);
    // A negative receipt must also prevent a delayed commit from publishing this run.
    if (active.get(backup.id)?.id === data.id) await forgetSnapshot(backup.id);
    return null;
  }
  if (op === 'snapshot.begin') {
    const { sourceCreatedAt } = data;
    if (!validSnapshotDate(sourceCreatedAt)) throw invalidCopy();
    await forgetSnapshot(backup.id);
    using _space = await reserveSpace?.();
    const history = await listSnapshots(backup);
    const previous = history.find((item) => !item.damage);
    const incoming = new Incoming(backup, sourceCreatedAt, previous?.id, completeTimes(history));
    if (_space) incoming.usage = new TransferUsage(prisma, backup, incoming.directory, _space);
    try {
      await incoming.start();
    } catch (error) {
      clearTimeout(incoming.expiry);
      throw error;
    }
    active.set(backup.id, incoming);
    return incoming.id;
  }
  const incoming = active.get(backup.id);
  if (!incoming || incoming.id !== data.id) throw invalidCopy();
  try {
    if (!incoming.matches(backup)) throw invalidCopy();
    using _space = await reserveSpace?.();
    if (incoming.usage) {
      if (!_space) throw accountingError();
      incoming.usage.lease = _space;
    }
    await incoming.refresh();
    if (op !== 'snapshot.commit') return await incoming.receive(op, data, bytes, signal);
    await forgetSnapshot(backup.id);
    return await incoming.commit(prisma, data.digest, signal);
  } catch (error) {
    await forgetSnapshot(backup.id);
    throw error;
  }
}
