import { isRecord, isResumeOffset, isSha256, selectedBackupCategories, transferChunkSize } from '@repo/shared/common';
import type { Backup } from '@repo/shared/server';
import { createHash, hash } from 'node:crypto';
import fs from 'node:fs/promises';
import { invalidCopy, sourceChanged } from './api-message';
import { backupStats } from './backup-config';
import { snapshotDate } from './backup-snapshot-store';
import type { BackupCall } from './backup-peer';
import { environment } from './env.validation';
import { FileScope, holdChild, type FileEntry } from './file-scope';
import { hashFile, mediaFileVersion } from './media-assets';
import { snapshotDigestEntry, snapshotPageSize, snapshotPath, type SnapshotEntry } from './backup-manifest';

type SourceEntry = Omit<SnapshotEntry, 'sha256' | 'stored'> & { directory: boolean };

async function version(file: string) {
  const identity = mediaFileVersion(await fs.stat(file, { bigint: true }));
  return hash('sha256', identity);
}

// Hold parents during the walk, including while awaiting receiver replies.
// Only names for the current directories and a bounded metadata page are held.
async function* scan(entry: FileEntry, path: string, signal: AbortSignal): AsyncGenerator<SourceEntry> {
  signal.throwIfAborted();
  const before = await version(entry.path);
  const directory = entry.stats.isDirectory();
  const note = !directory && path.startsWith('notes/');
  yield {
    path,
    size: directory ? 0 : entry.stats.size,
    mtimeMs: entry.stats.mtimeMs,
    directory,
    // Notes are exported into a fresh private directory on every run.
    version: note ? await hashFile(entry.path, 'sha256', signal) : before,
  };
  if (directory) {
    const root = !path.includes('/');
    const list = async () => (await fs.readdir(entry.path)).filter((name) => !root || !name.startsWith('_')).sort();
    const names = await list();
    for (const name of names) {
      await using handles = new AsyncDisposableStack();
      const child = await holdChild(handles, entry, name, { required: true });
      if (!child) throw sourceChanged();
      if (root && path !== 'notes' && !child.stats.isDirectory()) continue;
      yield* scan(child, path + '/' + name, signal);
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
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(transferChunkSize, entry.size));
  let position = 0;
  // Hash even a resumed prefix. Only the missing bytes cross the network.
  do {
    signal.throwIfAborted();
    const length = Math.min(buffer.length, entry.size - position);
    const { bytesRead } = await input.read(buffer, 0, length, position);
    if (length && !bytesRead) throw sourceChanged();
    hash.update(buffer.subarray(0, bytesRead));
    const start = position;
    position += bytesRead;
    if (position === entry.size) {
      if ((await version(file.path)) !== before) throw sourceChanged();
      const sha256 = hash.digest('hex');
      if (kind === 'notes' && sha256 !== entry.version) throw sourceChanged();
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
  return { snapshot: value.snapshot, stats: backupStats(value.stats), cleanupPending: value.cleanupPending };
}

export async function runSnapshot(
  backup: Backup,
  notesPath: string | undefined,
  call: BackupCall,
  signal: AbortSignal,
  beforeCommit: (id: string) => Promise<void>
) {
  const id = await call<string>('snapshot.begin', { sourceCreatedAt: new Date().toISOString() });
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw invalidCopy();
  const digest = createHash('sha256');
  const roots = { files: environment.filesPath, notes: notesPath, photos: environment.storagePath };
  // The receiver merges manifests in path order.
  for (const kind of selectedBackupCategories(backup).sort()) {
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
        digest.update(snapshotDigestEntry(entry, sha256));
      }
      page.length = bytes = 0;
    };
    for await (const entry of scan(root, kind, signal)) {
      snapshotPath(location, entry.path);
      const length = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (page.length >= snapshotPageSize || bytes + length > 240 * 1024) await flush();
      bytes += length;
      page.push(entry);
    }
    await flush();
  }
  signal.throwIfAborted();
  await beforeCommit(id);
  return snapshotReceipt(id, await call('snapshot.commit', { id, digest: digest.digest('hex') }));
}
