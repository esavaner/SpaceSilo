import { isRecord, transferChunkSize } from '@repo/shared/common';
import type { Backup, BackupStatsResponse } from '@repo/shared/server';
import { createHash, randomUUID, type Hash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Err } from './api-message';
import { environment } from './env.validation';
import {
  listSnapshots,
  pairDirectory,
  pruneSnapshots,
  snapshotDirectory,
  snapshotEntries,
  snapshotPath,
  type SnapshotEntry,
} from './backup-snapshot-store';

const invalid = () => Err.Conflict('api.file.verificationFailed');
const sha = (value: unknown): value is string => typeof value === 'string' && /^[\da-f]{64}$/.test(value);
const emptyStats = () => ({ count: 0, sizeBytes: 0 });

function categories(backup: Backup) {
  return [backup.copyFiles && 'files', backup.copyNotes && 'notes', backup.copyPhotos && 'photos'].filter(Boolean);
}

// Both scans use sorted names within each directory (so a/b precedes a.txt).
function comparePaths(a: string, b: string) {
  const left = a.split('/');
  const right = b.split('/');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length;
}

async function storedVersion(file: string) {
  const stats = await fs.lstat(file, { bigint: true });
  if (!stats.isFile()) throw invalid();
  // Creating another hard link changes ctime even when content is unchanged.
  return [stats.dev, stats.ino, stats.birthtimeNs, stats.size, stats.mtimeNs].join(':');
}

async function partialSize(file: string) {
  try {
    const stats = await fs.lstat(file);
    if (!stats.isFile()) throw invalid();
    if (stats.nlink === 1) return stats.size;
    // A restart after publication but before cleanup left a link into a
    // committed generation. Never open that inode for writing.
    await fs.unlink(file);
    return 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

type Pending = { entry: SnapshotEntry; file: string; offset: number };
type Verification = { sha256: string; hash: Hash; offset: number };

// Peer calls are serialized per pair. Only one manifest page lives in memory.
// Incomplete bytes survive a restart and are keyed by both path and revision.
class Incoming {
  readonly id = randomUUID();
  readonly expiry: NodeJS.Timeout;
  readonly stats: BackupStatsResponse = {
    photos: emptyStats(),
    files: emptyStats(),
    notes: emptyStats(),
    totalCount: 0,
    totalSizeBytes: 0,
  };
  readonly directory: string;
  readonly staging: string;
  readonly parts: string;
  private readonly digest = createHash('sha256');
  private readonly roots = new Set<string>();
  private readonly pending: Pending[] = [];
  private readonly page: SnapshotEntry[] = [];
  private cursor = 0;
  private lastPath = '';
  private verification?: Verification;

  constructor(
    private readonly backup: Backup,
    private readonly sourceCreatedAt: string,
    private readonly previous?: string
  ) {
    this.directory = pairDirectory(backup);
    this.staging = path.join(this.directory, '.pending');
    this.parts = path.join(this.directory, '.parts');
    this.expiry = setTimeout(() => forget(backup.id), 30 * 60_000).unref();
  }

  matches(backup: Backup) {
    // The receiver updates this record on edit, confirmation or unlink.
    return !backup.pending && !backup.unlinked && this.backup.updatedAt.getTime() === backup.updatedAt.getTime();
  }

  async start() {
    if (!(await fs.lstat(environment.storagePath)).isDirectory()) throw invalid();
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await fs.rm(this.staging, { recursive: true, force: true });
    await fs.mkdir(this.staging);
    await fs.mkdir(this.parts, { recursive: true });
    if (!(await fs.lstat(this.parts)).isDirectory()) throw invalid();
    // Fail before requesting any payload if the mount cannot retain hard links.
    const manifest = path.join(this.staging, 'manifest.ndjson');
    const probe = path.join(this.staging, '.probe');
    await fs.writeFile(manifest, '', { flag: 'wx' });
    await fs.link(manifest, probe);
    await fs.unlink(probe);
  }

  private async flush() {
    if (this.pending.length) throw invalid();
    if (!this.page.length) return;
    let lines = '';
    for (const entry of this.page) {
      this.digest.update(JSON.stringify([entry.path, entry.size, entry.sha256]));
      lines += JSON.stringify(entry) + '\n';
    }
    await fs.appendFile(path.join(this.staging, 'manifest.ndjson'), lines);
    this.page.length = 0;
  }

  private parse(value: unknown): SnapshotEntry {
    if (!isRecord(value)) throw invalid();
    const { path, size, version, mtimeMs, directory } = value;
    if (
      typeof path !== 'string' ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      typeof mtimeMs !== 'number' ||
      !Number.isFinite(mtimeMs) ||
      !sha(version) ||
      typeof directory !== 'boolean' ||
      (directory && size !== 0) ||
      comparePaths(path, this.lastPath) <= 0
    )
      throw invalid();
    const [root, child] = path.split('/');
    if (!categories(this.backup).includes(root)) throw invalid();
    if (!child) {
      if (!directory) throw invalid();
      this.roots.add(root);
    }
    this.lastPath = path;
    return { path, size, version, mtimeMs, sha256: directory ? null : '' };
  }

  async plan(entries: unknown, signal?: AbortSignal) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 128) throw invalid();
    await this.flush();
    const replies: (number | string | null)[] = [];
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
          await fs.mkdir(target);
          replies.push(null);
          continue;
        }
        const category = entry.path.split('/')[0] as 'photos' | 'files' | 'notes';
        this.stats[category].sizeBytes += entry.size;
        this.stats.totalSizeBytes += entry.size;
        if (entry.path !== 'notes/manifest.json') {
          this.stats[category].count++;
          this.stats.totalCount++;
        }
        while (prior && comparePaths(prior.path, entry.path) < 0) {
          signal?.throwIfAborted();
          this.cursor += Buffer.byteLength(JSON.stringify(prior)) + 1;
          prior = (await iterator?.next())?.value;
        }
        if (
          previous &&
          prior &&
          prior.path === entry.path &&
          prior.version === entry.version &&
          prior.size === entry.size &&
          sha(prior.sha256)
        ) {
          const retained = snapshotPath(previous, prior.path);
          const current = await storedVersion(retained).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (current && prior.stored === current) {
            await fs.link(retained, target);
            entry.stored = prior.stored;
            entry.sha256 = prior.sha256;
            replies.push(entry.sha256);
            continue;
          }
        }
        const key = createHash('sha256')
          .update(JSON.stringify([entry.path, entry.version, entry.size]))
          .digest('hex');
        const file = path.join(this.parts, key);
        let offset = await partialSize(file);
        if (offset > entry.size) {
          await fs.unlink(file);
          offset = 0;
        }
        this.pending.push({ entry, file, offset });
        replies.push(offset);
      }
    } finally {
      await iterator?.return(undefined);
    }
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
      throw invalid();
    const { file, offset, entry } = current;
    const next = offset + bytes.length;
    if (next > entry.size || (next !== entry.size && (!bytes.length || data.sha256 !== undefined))) throw invalid();
    if ((await partialSize(file)) !== offset) throw invalid();
    await fs.appendFile(file, bytes);
    current.offset = next;
    if (next < entry.size) return false;
    if (!sha(data.sha256)) throw invalid();
    this.verification = { sha256: data.sha256, hash: createHash('sha256'), offset: 0 };
    return this.verify(signal);
  }

  async verify(signal?: AbortSignal) {
    const verification = this.verification;
    if (!verification) throw invalid();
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
        if (!bytesRead) throw invalid();
        verification.hash.update(buffer.subarray(0, bytesRead));
        verification.offset += bytesRead;
        if (Date.now() > until) return false;
      }
    }
    if (verification.hash.digest('hex') !== verification.sha256 || (await partialSize(file)) !== entry.size) {
      await fs.unlink(file);
      throw invalid();
    }
    const modified = new Date(entry.mtimeMs);
    await fs.utimes(file, modified, modified);
    await fs.link(file, snapshotPath(this.staging, entry.path));
    entry.stored = await storedVersion(file);
    entry.sha256 = verification.sha256;
    this.pending.shift();
    this.verification = undefined;
    return true;
  }

  async commit(digest: unknown, signal?: AbortSignal) {
    await this.flush();
    if (this.roots.size !== categories(this.backup).length || this.digest.digest('hex') !== digest) throw invalid();
    // Keep generation order unambiguous even across a clock adjustment.
    const [latest] = await listSnapshots(this.backup);
    const createdAt = new Date(Math.max(Date.now(), latest ? Date.parse(latest.createdAt) + 1 : 0)).toISOString();
    const id = createdAt.replaceAll(':', '-') + '-' + this.id;
    const metadata = { createdAt, sourceCreatedAt: this.sourceCreatedAt, stats: this.stats };
    await fs.writeFile(path.join(this.staging, 'stats.json'), JSON.stringify(metadata), { flag: 'wx' });
    signal?.throwIfAborted();
    await fs.rename(this.staging, path.join(this.directory, id));
    await fs.rm(this.parts, { recursive: true, force: true });
    await pruneSnapshots(this.backup);
    return this.stats;
  }
}

const active = new Map<string, Incoming>();

function forget(id: string) {
  clearTimeout(active.get(id)?.expiry);
  active.delete(id);
}

export async function receiveSnapshot(backup: Backup, op: string, data: unknown, bytes: Buffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (backup.pending || backup.unlinked || !isRecord(data) || (op !== 'snapshot.write' && bytes.length))
    throw invalid();
  if (op === 'snapshot.begin') {
    const { sourceCreatedAt } = data;
    if (
      typeof sourceCreatedAt !== 'string' ||
      !Number.isFinite(Date.parse(sourceCreatedAt)) ||
      new Date(sourceCreatedAt).toISOString() !== sourceCreatedAt
    )
      throw invalid();
    forget(backup.id);
    const incoming = new Incoming(backup, sourceCreatedAt, (await listSnapshots(backup))[0]?.id);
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
  if (!incoming || incoming.id !== data.id) throw invalid();
  try {
    if (!incoming.matches(backup)) throw invalid();
    incoming.expiry.refresh();
    switch (op) {
      case 'snapshot.plan':
        return await incoming.plan(data.entries, signal);
      case 'snapshot.write':
        return await incoming.write(data, bytes, signal);
      case 'snapshot.verify':
        return await incoming.verify(signal);
      case 'snapshot.commit':
        forget(backup.id);
        return await incoming.commit(data.digest, signal);
      default:
        throw invalid();
    }
  } catch (error) {
    forget(backup.id);
    throw error;
  }
}
