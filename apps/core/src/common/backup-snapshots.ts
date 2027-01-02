import { isRecord, isResumeOffset, isSha256, selectedBackupCategories, transferChunkSize } from '@repo/shared/common';
import type { BackupScope } from '@repo/shared/common';
import { createHash, hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import type { LibraryCapture } from './backup-capture';
import { invalidCopy, sourceChanged } from './api-message';
import { backupStats } from './backup-config';
import { snapshotDate, validSnapshotDate } from './backup-snapshot-store';
import type { BackupCall } from './backup-peer';
import { environment } from './env.validation';
import { FileScope, holdChild, type FileEntry } from './file-scope';
import { hashFile, mediaFileVersion } from './media-assets';
import {
  manifestLines,
  snapshotDigestEntry,
  snapshotPageSize,
  snapshotPath,
  type SnapshotEntry,
} from './backup-manifest';

type SourceEntry = Omit<SnapshotEntry, 'sha256' | 'stored'> & { directory: boolean };

async function version(file: string) {
  const identity = mediaFileVersion(await fs.stat(file, { bigint: true }));
  return hash('sha256', identity);
}

// Hold parents during the walk.
// Only names for the current directories and a bounded metadata page are held.
export async function* scan(
  entry: FileEntry,
  path: string,
  signal: AbortSignal,
  capture?: LibraryCapture
): AsyncGenerator<SourceEntry> {
  signal.throwIfAborted();
  const directory = entry.stats.isDirectory();
  if (!directory && capture && !capture.includesFile(path)) return;
  const before = await version(entry.path);
  const note = !directory && path.startsWith('notes/');
  yield {
    path,
    size: directory ? 0 : entry.stats.size,
    mtimeMs: entry.stats.mtimeMs,
    directory,
    // Notes are exported into a fresh private directory on every run.
    version: note ? (capture?.noteVersion(path) ?? (await hashFile(entry.path, 'sha256', signal))) : before,
  };
  if (directory) {
    const root = !path.includes('/');
    const list = async () => (await fs.readdir(entry.path)).filter((name) => !root || !name.startsWith('_')).sort();
    const names = await list();
    for (const name of names) {
      if (capture && !capture.includes(path, name)) continue;
      await using handles = new AsyncDisposableStack();
      const child = await holdChild(handles, entry, name, { required: true });
      if (!child) throw sourceChanged();
      if (root && path !== 'notes' && !child.stats.isDirectory()) continue;
      yield* scan(child, path + '/' + name, signal, capture);
    }
    // Concurrent initialization of a reserved root doesn't affect the mirror.
    if ((await version(entry.path)) !== before && (!root || JSON.stringify(names) !== JSON.stringify(await list())))
      throw sourceChanged();
  }
}

async function sendFile(
  root: FileEntry,
  entry: SourceEntry,
  offset: number,
  id: string,
  call: BackupCall,
  signal: AbortSignal
) {
  if (!isResumeOffset(offset, entry.size)) throw invalidCopy();
  await using handles = new AsyncDisposableStack();
  const [kind, ...names] = entry.path.split('/');
  let file = root;
  for (const name of names) {
    const child = await holdChild(handles, file, name, { required: true });
    if (!child) throw sourceChanged();
    file = child;
  }
  const before = await version(file.path);
  if (!file.stats.isFile() || file.stats.size !== entry.size || (kind !== 'notes' && before !== entry.version))
    throw sourceChanged();
  const input = handles.use(await fs.open(file.path, 'r'));
  // The receiver checks the exported note digest against the received bytes.
  const hash = kind === 'notes' ? undefined : createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(transferChunkSize, entry.size));
  let position = 0;
  // Hash even a resumed prefix. Only the missing bytes cross the network.
  do {
    signal.throwIfAborted();
    const length = Math.min(buffer.length, entry.size - position);
    const { bytesRead } = await input.read(buffer, 0, length, position);
    if (length && !bytesRead) throw sourceChanged();
    hash?.update(buffer.subarray(0, bytesRead));
    const start = position;
    position += bytesRead;
    if (position === entry.size) {
      if ((await version(file.path)) !== before) throw sourceChanged();
      const sha256 = hash?.digest('hex') ?? entry.version;
      let verified = await call<boolean>(
        'snapshot.write',
        { id, path: entry.path, offset, sha256 },
        buffer.subarray(offset - start, bytesRead)
      );
      while (!verified) {
        signal.throwIfAborted();
        verified = await call<boolean>('snapshot.verify', { id });
      }
      return sha256;
    }
    if (position > offset) {
      await call('snapshot.write', { id, path: entry.path, offset }, buffer.subarray(offset - start, bytesRead));
      offset = position;
    }
  } while (position < entry.size);
  throw sourceChanged();
}

export function snapshotReceipt(id: string, value: unknown) {
  if (
    !isRecord(value) ||
    typeof value.snapshot !== 'string' ||
    !snapshotDate(value.snapshot) ||
    !value.snapshot.endsWith('-' + id) ||
    typeof value.cleanupPending !== 'boolean'
  )
    throw invalidCopy();
  if (value.capturedAt !== undefined && !validSnapshotDate(value.capturedAt)) throw invalidCopy();
  return {
    snapshot: value.snapshot,
    stats: backupStats(value.stats),
    cleanupPending: value.cleanupPending,
    capturedAt: value.capturedAt ? new Date(value.capturedAt) : null,
    completeAt: validSnapshotDate(value.completeAt) ? new Date(value.completeAt) : null,
    completePublishedAt: validSnapshotDate(value.completePublishedAt) ? new Date(value.completePublishedAt) : null,
  };
}

// Record one ordered walk. Recheck the recorded identities (including reused
// files and parent directories) without enumerating the tree or hashing it again.
async function recordWalk(capture: LibraryCapture, kind: string, location: string, signal: AbortSignal) {
  using scope = new FileScope(location);
  await using output = await fs.open(join(capture.directory, kind + '.ndjson'), 'wx');
  let lines = '';
  for await (const entry of scan(scope.root(), kind, signal, capture)) {
    snapshotPath(location, entry.path);
    lines += JSON.stringify(entry) + '\n';
    if (lines.length >= 128 * 1024) {
      await output.writeFile(lines);
      lines = '';
    }
  }
  if (lines) await output.writeFile(lines);
}

async function* recorded(capture: LibraryCapture, kind: string): AsyncGenerator<SourceEntry> {
  for await (const line of manifestLines(join(capture.directory, kind + '.ndjson'))) yield JSON.parse(line);
}

export async function runSnapshot(
  backup: BackupScope,
  notesPath: string | undefined,
  call: BackupCall,
  signal: AbortSignal,
  beforeCommit: (id: string) => Promise<void>,
  capture?: LibraryCapture
) {
  const roots = { files: environment.filesPath, notes: notesPath, photos: environment.storagePath };
  const categories = selectedBackupCategories(backup).sort();
  if (capture) for (const kind of categories) await recordWalk(capture, kind, roots[kind]!, signal);
  const sourceCreatedAt = capture?.capturedAt ?? new Date().toISOString();
  const id = await call<string>('snapshot.begin', { sourceCreatedAt });
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw invalidCopy();
  const digest = createHash('sha256');
  if (backup.entireLibrary) {
    if (!capture?.recoverySha256) throw invalidCopy();
    for await (const bytes of createReadStream(capture.recovery, { highWaterMark: 1024 * 1024, signal })) {
      await call('snapshot.recovery', { id }, bytes);
    }
  }
  // The receiver merges manifests in path order.
  for (const kind of categories) {
    const location = roots[kind];
    if (!location) continue;
    using scope = new FileScope(location);
    // Never recreate a missing source mount as an apparently empty mirror.
    const root = scope.root();
    const page: SourceEntry[] = [];
    let bytes = 0;
    const flush = async () => {
      if (!page.length) return;
      const plan = await call<(number | string | null)[]>('snapshot.plan', { id, entries: page });
      if (!Array.isArray(plan) || page.length !== plan.length) throw invalidCopy();
      for (const [index, entry] of page.entries()) {
        const reply = plan[index];
        const sha256 = typeof reply === 'number' ? await sendFile(root, entry, reply, id, call, signal) : reply;
        if (entry.directory ? sha256 !== null : !isSha256(sha256)) throw invalidCopy();
        capture?.checkFile(entry.path, sha256);
        digest.update(snapshotDigestEntry(entry, sha256));
      }
      page.length = bytes = 0;
    };
    for await (const entry of capture ? recorded(capture, kind) : scan(root, kind, signal)) {
      signal.throwIfAborted();
      snapshotPath(location, entry.path);
      const length = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (page.length >= snapshotPageSize || bytes + length > 240 * 1024) await flush();
      bytes += length;
      page.push(entry);
    }
    await flush();
  }
  if (capture) {
    const { recoverySha256 } = capture;
    if (recoverySha256) {
      digest.update(recoverySha256);
      while (!(await call<boolean>('snapshot.prepare', { id, recoverySha256 }))) signal.throwIfAborted();
    }
    for (const kind of categories) {
      if (kind === 'notes') continue;
      for await (const entry of recorded(capture, kind)) {
        signal.throwIfAborted();
        const file = join(roots[kind], ...entry.path.split('/').slice(1));
        const stats = await fs.lstat(file, { bigint: true }).catch(() => null);
        if (!stats || hash('sha256', mediaFileVersion(stats)) !== entry.version) throw sourceChanged();
      }
    }
    await capture.validate();
  }
  signal.throwIfAborted();
  await beforeCommit(id);
  return snapshotReceipt(id, await call('snapshot.commit', { id, digest: digest.digest('hex') }));
}
