import { transferChunkSize } from '@repo/shared/common';
import type { Backup, BackupStatsResponse } from '@repo/shared/server';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { Err } from './api-message';
import type { BackupCall } from './backup-peer';
import { environment } from './env.validation';
import { FileScope, holdChild, type FileEntry } from './file-scope';
import { hashFile, mediaFileVersion } from './media-assets';
import { snapshotPath, type SnapshotEntry } from './backup-snapshot-store';

export {
  listSnapshots,
  snapshotDirectory,
  snapshotEntries,
  snapshotPath,
  type SnapshotEntry,
} from './backup-snapshot-store';
export { receiveSnapshot } from './backup-snapshot-receiver';

type SourceEntry = Omit<SnapshotEntry, 'sha256' | 'stored'> & { directory: boolean };
const conflict = () => Err.Conflict('api.file.sourceChanged');
const invalid = () => Err.Conflict('api.file.verificationFailed');

async function version(file: string) {
  const identity = mediaFileVersion(await fs.stat(file, { bigint: true }));
  return createHash('sha256').update(identity).digest('hex');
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
      if (!child) throw conflict();
      if (root && path !== 'notes' && !child.stats.isDirectory()) continue;
      yield* scan(child, path + '/' + name, signal);
    }
    // Concurrent initialization of a reserved root doesn't affect the mirror.
    if ((await version(entry.path)) !== before && (!root || JSON.stringify(names) !== JSON.stringify(await list())))
      throw conflict();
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
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.size) throw invalid();
  await using handles = new AsyncDisposableStack();
  const [kind, ...names] = entry.path.split('/');
  let file = root;
  for (const name of names) {
    const child = await holdChild(handles, file, name, { required: true });
    if (!child) throw conflict();
    file = child;
  }
  const before = await version(file.path);
  if (!file.stats.isFile() || file.stats.size !== entry.size || (kind !== 'notes' && before !== entry.version))
    throw conflict();
  const input = handles.use(await fs.open(file.path, 'r'));
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(transferChunkSize, entry.size));
  let position = 0;
  // Hash even a resumed prefix. Only the missing bytes cross the network.
  do {
    signal.throwIfAborted();
    const length = Math.min(buffer.length, entry.size - position);
    const { bytesRead } = await input.read(buffer, 0, length, position);
    if (length && !bytesRead) throw conflict();
    hash.update(buffer.subarray(0, bytesRead));
    const start = position;
    position += bytesRead;
    if (position === entry.size) {
      if ((await version(file.path)) !== before) throw conflict();
      const sha256 = hash.digest('hex');
      if (kind === 'notes' && sha256 !== entry.version) throw conflict();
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
  throw conflict();
}

export async function runSnapshot(
  backup: Backup,
  notesPath: string | undefined,
  call: BackupCall,
  signal: AbortSignal
): Promise<BackupStatsResponse> {
  const id = await call<string>('snapshot.begin', { sourceCreatedAt: new Date().toISOString() });
  const digest = createHash('sha256');
  const roots = [
    ['files', backup.copyFiles && environment.filesPath],
    ['notes', backup.copyNotes && notesPath],
    ['photos', backup.copyPhotos && environment.storagePath],
  ] as const;
  for (const [kind, location] of roots) {
    if (!location) continue;
    using scope = new FileScope(location);
    // Never recreate a missing source mount as an apparently empty mirror.
    const root = scope.root();
    const page: SourceEntry[] = [];
    let bytes = 0;
    const flush = async () => {
      if (!page.length) return;
      const plan = await call<(number | string | null)[]>('snapshot.plan', { id, entries: page });
      if (!Array.isArray(plan) || page.length !== plan.length) throw invalid();
      for (const [index, entry] of page.entries()) {
        const reply = plan[index];
        const sha256 = typeof reply === 'number' ? await sendFile(root, entry, reply, id, call, signal) : reply;
        if (entry.directory ? sha256 !== null : typeof sha256 !== 'string' || !/^[\da-f]{64}$/.test(sha256))
          throw invalid();
        digest.update(JSON.stringify([entry.path, entry.size, sha256]));
      }
      page.length = bytes = 0;
    };
    for await (const entry of scan(root, kind, signal)) {
      snapshotPath(location, entry.path);
      const length = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (page.length >= 128 || bytes + length > 240 * 1024) await flush();
      bytes += length;
      page.push(entry);
    }
    await flush();
  }
  signal.throwIfAborted();
  return call<BackupStatsResponse>('snapshot.commit', { id, digest: digest.digest('hex') });
}
