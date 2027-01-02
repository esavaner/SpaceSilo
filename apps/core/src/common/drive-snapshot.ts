import { isRecord, type DriveCleanup } from '@repo/shared/common';
import { Logger } from '@nestjs/common';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { Err, invalidCopy } from './api-message';
import { captureLibrary, type LibraryCapture } from './backup-capture';
import { comparePaths } from './backup-manifest';
import type { BackupCall } from './backup-peer';
import { Incoming, partName, retainedFile } from './backup-snapshot-receiver';
import { ignoreMissing } from './utils';
import { inspectSnapshot, snapshotDate, snapshotDirectory, snapshotEntries } from './backup-snapshot-store';
import { runSnapshot, scan } from './backup-snapshots';
import { driveSpace, type DriveArchive, type DriveMount, type MountedDrive, revisionOf } from './drive-mount';
import { environment } from './env.validation';
import { FileScope, moveExclusive } from './file-scope';
import type { PrismaService } from './prisma.service';
import { recoveryDates } from './recovery-point';

const library = { copyFiles: true, copyNotes: true, copyPhotos: true, entireLibrary: true };

export async function driveHistory(archive: DriveArchive) {
  const dates = await recoveryDates(archive);
  const latest = dates[0];
  if (
    latest &&
    ('reason' in latest || (await inspectSnapshot(archive.driveRoot, latest.snapshot)).coverage !== 'complete')
  )
    throw Err.Conflict('api.backup.damaged');
  return { latest, dates };
}

export async function estimateDrive(
  archive: DriveArchive,
  previous: string | undefined,
  capture: LibraryCapture,
  signal: AbortSignal
) {
  const roots = { files: environment.filesPath, notes: capture.notes, photos: environment.storagePath };
  const directory = previous && snapshotDirectory(archive, previous);
  const parts = join(archive.driveRoot, '.parts');
  const staged = await fs.lstat(parts).catch(ignoreMissing);
  if (staged && !staged.isDirectory()) throw invalidCopy();
  await using entries = previous ? snapshotEntries(archive, previous) : undefined;
  let prior = (await entries?.next())?.value;
  let libraryBytes = 0;
  let reusedBytes = 0;
  let bytes = (await fs.stat(capture.recovery)).size;
  for (const [kind, root] of Object.entries(roots)) {
    using scope = new FileScope(root);
    for await (const entry of scan(scope.root(), kind, signal, capture)) {
      bytes += Buffer.byteLength(JSON.stringify(entry)) + (entry.directory ? 1 : 160);
      if (entry.directory) continue;
      libraryBytes += entry.size;
      while (prior && comparePaths(prior.path, entry.path) < 0) prior = (await entries?.next())?.value;
      if (directory && (await retainedFile(directory, prior, entry, true))) {
        reusedBytes += entry.size;
        continue;
      }
      // Requiring the entire file to fit twice would prevent resuming a nearly full drive.
      const part = staged && (await fs.lstat(join(parts, partName(entry))).catch(ignoreMissing));
      if (part && !part.isFile()) throw invalidCopy();
      bytes += entry.size - (part && part.size <= entry.size ? part.size : 0);
    }
  }
  return { newBytes: bytes, libraryBytes, reusedBytes, skippedGalleryFiles: capture.skippedGalleryFiles };
}

// Once the dated tree is durable, drop redundant transfer links. Single-link
// parts can still be resumed and require an explicit cleanup confirmation.
async function releasePublishedLinks(parts: string, disk: DriveMount) {
  if (!(await fs.lstat(parts)).isDirectory()) throw invalidCopy();
  let empty = true;
  for await (const entry of await fs.opendir(parts)) {
    const file = join(parts, entry.name);
    if (entry.isFile() && (await fs.lstat(file)).nlink > 1) await fs.unlink(file);
    else empty = false;
  }
  if (empty) await fs.rmdir(parts);
  else await disk.syncDirectory(parts);
}

async function syncTree(directory: string, disk: DriveMount, signal: AbortSignal) {
  for await (const entry of await fs.opendir(directory)) {
    signal.throwIfAborted();
    if (entry.isDirectory()) await syncTree(join(directory, entry.name), disk, signal);
    else if (!entry.isFile()) throw invalidCopy();
  }
  await disk.syncDirectory(directory);
}

async function publish(
  incoming: Incoming,
  digest: unknown,
  disk: DriveMount,
  mount: MountedDrive,
  signal: AbortSignal
) {
  const snapshot = await incoming.seal(digest);
  for (const name of ['stats.json', 'manifest.ndjson', 'recovery.ndjson']) {
    await using file = await fs.open(join(incoming.staging, name), 'r+');
    await file.sync();
  }
  await syncTree(incoming.staging, disk, signal);
  await mount.check();
  signal.throwIfAborted();
  if (!moveExclusive(incoming.staging, join(incoming.directory, snapshot))) throw invalidCopy();
  await disk.syncDirectory(incoming.directory);
  await mount.check();
  try {
    await releasePublishedLinks(incoming.parts, disk);
    await disk.syncDirectory(incoming.directory);
  } catch {
    Logger.warn('Saved the drive backup but could not remove temporary links.');
  }
  await mount.check();
  return { snapshot, stats: incoming.stats, cleanupPending: false };
}

export async function withDriveCapture<T>(
  db: PrismaService,
  signal: AbortSignal,
  use: (capture: LibraryCapture) => Promise<T>
) {
  const root = join(environment.appDataPath, 'backup-exports');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await using staging = await fs.mkdtempDisposable(join(root, 'notes-'));
  using capture = await captureLibrary(db, library, staging.path, signal, { indexedPhotosOnly: true });
  return await use(capture);
}

export async function saveDrive(
  archive: DriveArchive,
  previous: string | undefined,
  capture: LibraryCapture,
  signal: AbortSignal,
  { disk, mount, sourceServerLabel }: { disk: DriveMount; mount: MountedDrive; sourceServerLabel: string }
) {
  const incoming = new Incoming({ ...archive, ...library, sourceServerLabel }, capture.capturedAt, previous);
  async function dispatch(op: string, data: unknown, bytes: Buffer = Buffer.alloc(0)): Promise<unknown> {
    if (!isRecord(data)) throw invalidCopy();
    if (op === 'snapshot.begin') {
      await mount.check();
      await incoming.start();
      return incoming.id;
    }
    if (op === 'snapshot.commit') return publish(incoming, data.digest, disk, mount, signal);
    if (bytes.length || op === 'snapshot.plan') {
      await driveSpace(mount.root, bytes.length + 65536);
      await mount.check();
    }
    return incoming.receive(op, data, bytes, signal);
  }
  const call: BackupCall = <T>(op: string, data: unknown, bytes?: Buffer) => dispatch(op, data, bytes) as Promise<T>;
  try {
    const result = await runSnapshot(library, capture.notes, call, signal, async () => {}, capture);
    return { lastSnapshot: result.snapshot };
  } finally {
    await incoming.close();
  }
}

export async function cleanupPlan(archive: DriveArchive, revision: string) {
  const { dates } = await driveHistory(archive);
  const names = await fs.readdir(archive.driveRoot);
  const folders = ['.parts', '.pending', '.discard'].filter((name) => names.includes(name));
  const remove = dates.slice(1).flatMap((date) => ('reason' in date ? [] : [date.snapshot]));
  const preview: DriveCleanup = {
    revision: revisionOf(revision, dates, folders),
    dates: remove.map((id) => snapshotDate(id)!),
    unfinished: folders.length > 0,
  };
  return { preview, folders, remove };
}

export async function cleanDrive(
  archive: DriveArchive,
  disk: DriveMount,
  mount: MountedDrive,
  plan: Awaited<ReturnType<typeof cleanupPlan>>
) {
  const root = archive.driveRoot;
  for (const name of plan.folders) {
    await mount.check();
    await fs.rm(join(root, name), { recursive: true });
  }
  for (const id of plan.remove) {
    await mount.check();
    const discard = join(root, '.discard');
    if (!moveExclusive(snapshotDirectory(archive, id), discard)) throw invalidCopy();
    await disk.syncDirectory(root);
    await fs.rm(discard, { recursive: true });
  }
  await disk.syncDirectory(root);
}
