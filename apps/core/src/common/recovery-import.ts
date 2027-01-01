import { NotFoundException } from '@nestjs/common';
import { Prisma, type RecoveryJob, type RecoveryPart } from '@repo/shared/server';
import { hash } from 'node:crypto';
import { lstat, mkdir, opendir, readFile, rmdir, unlink } from 'node:fs/promises';
import { Err, invalidCopy, invalidPath } from './api-message';
import { manifestLines, noteFile, validEntry, type SnapshotEntry } from './backup-manifest';
import { parseNote } from './backup-restore';
import { childPath, FileScope, moveExclusive } from './file-scope';
import { mediaFileVersion, verifiedMediaVersion } from './media-assets';
import type { PrismaService } from './prisma.service';
import { importAccess, mapped, verifiedMetadata, type RecoveryMapping } from './recovery-access';
import {
  categoryOf,
  checkPart,
  fileKey,
  identity,
  parts,
  recoveryRoot,
  staging,
  stagingDirectories,
} from './recovery-transfer';
import { fileUri } from './shelf-path';
import { ignoreMissing } from './utils';

const collision = () => Err.Conflict('api.backup.importCollision');
const stat = (path: string) => lstat(path, { bigint: true }).catch(ignoreMissing);
const partId = (jobId: string, key: string) => ({ jobId_key: { jobId, key } });

function destination(scope: FileScope, shelves: Map<string, string>, path: string) {
  const [, source, ...segments] = path.split('/');
  const shelf = mapped(shelves, source);
  if (!segments.length) return childPath(scope.root().path, shelf);
  if (fileUri(shelf, ...segments) !== segments.join('/')) throw invalidPath();
  const name = segments.pop()!;
  return childPath(scope.directory(shelf, segments.join('/')).path, name);
}

async function requireEmpty(path: string) {
  for await (const _entry of await opendir(path)) throw collision();
}

// Give even an empty directory a recorded identity before making it visible
// under its final name. Sort deeper directories first during cancellation.
async function directory(db: PrismaService, jobId: string, dir: string, path: string, target: string) {
  const key = 'dir-' + path.split('/').length.toString().padStart(6, '0') + '-' + fileKey(path);
  const staged = childPath(dir, key);
  const where = partId(jobId, key);
  let part = await db.recoveryPart.findUnique({ where });
  let pending = await stat(staged);
  if (!part) {
    if (pending) throw collision();
    // Reserve this private name before mkdir so a lost database write can
    // be resumed without accepting an existing destination directory.
    part = await db.recoveryPart.create({ data: { jobId, key, path, identity: '' } });
  }
  if (!part.identity) {
    if (!pending) {
      await mkdir(staged, { mode: 0o700 });
      pending = await lstat(staged, { bigint: true });
    }
    if (!pending.isDirectory()) throw invalidCopy();
    part = await db.recoveryPart.update({ where, data: { identity: identity(pending) } });
  }
  if (pending) {
    if (!pending.isDirectory() || identity(pending) !== part.identity) throw invalidCopy();
    await requireEmpty(staged);
    if (!moveExclusive(staged, target)) throw collision();
  }
  const current = await stat(target);
  if (!current?.isDirectory() || identity(current) !== part.identity) throw collision();
}

async function publish(db: PrismaService, part: RecoveryPart, staged: string, target: string, entry: SnapshotEntry) {
  const pending = await stat(staged);
  if (pending) {
    checkPart(pending, part);
    if (part.publishedVersion || mediaFileVersion(pending) !== part.version) throw invalidCopy();
    if (!moveExclusive(staged, target)) throw collision();
  }
  const current = await stat(target);
  if (!current) throw invalidCopy();
  checkPart(current, part);
  const version = mediaFileVersion(current);
  if (part.publishedVersion === version) return;
  // A rename changes ctime. Only rehash if resuming across the rename/DB
  // boundary or if the file changed unexpectedly during publication.
  if (!pending || pending.size !== current.size || pending.mtimeNs !== current.mtimeNs) {
    if (
      (await verifiedMediaVersion(target, { hash: entry.sha256!, size: part.offset, fileVersion: null }, 'stored')) !==
      version
    )
      throw invalidCopy();
  }
  await db.recoveryPart.update({ where: partId(part.jobId, part.key), data: { publishedVersion: version } });
}

async function importNote(
  db: PrismaService,
  part: RecoveryPart,
  file: string,
  entry: SnapshotEntry,
  users: Map<string, string>,
  shelves: Map<string, string>
) {
  const current = await stat(file);
  if (!current) throw invalidCopy();
  checkPart(current, part);
  if (mediaFileVersion(current) !== part.version) throw invalidCopy();
  if (part.publishedVersion || entry.path === 'notes/manifest.json') return;
  const bytes = await readFile(file);
  if (hash('sha256', bytes) !== entry.sha256) throw invalidCopy();
  const note = parseNote(bytes.toString('utf8'), entry.path);
  await db.$transaction([
    db.note.create({ data: { ...note, ownerId: mapped(users, note.ownerId), shelfId: mapped(shelves, note.shelfId) } }),
    db.recoveryPart.update({ where: partId(part.jobId, part.key), data: { publishedVersion: part.version } }),
  ]);
}

export async function importRecovery(
  db: PrismaService,
  job: RecoveryJob,
  signal: AbortSignal,
  visiting: (path: string) => void
) {
  using scopes = new DisposableStack();
  const dirs = await stagingDirectories(db, job.id, scopes);
  visiting('manifest.ndjson');
  const manifest = await verifiedMetadata(db, job.id, dirs.notes, 'manifest.ndjson');
  visiting('recovery.ndjson');
  await verifiedMetadata(db, job.id, dirs.notes, 'recovery.ndjson');
  if (!job.mapping) {
    const personal = await db.shelf.findFirstOrThrow({ where: { personal: true } });
    for (const kind of ['files', 'photos'] as const) {
      visiting(kind + '/' + personal.id);
      using scope = new FileScope(recoveryRoot(kind));
      await requireEmpty(scope.directory(personal.id).path);
    }
  }
  visiting('recovery.ndjson');
  const mapping = await importAccess(db, job);
  const users = new Map(mapping.users);
  const shelves = new Map(mapping.shelves);
  // Empty shelves need both roots, even if a source volume had no entries.
  for (const [source, id] of shelves) {
    if (id === mapping.personalId) continue;
    for (const kind of ['files', 'photos'] as const) {
      signal.throwIfAborted();
      const path = kind + '/' + source;
      visiting(path);
      using scope = new FileScope(recoveryRoot(kind));
      await directory(db, job.id, dirs[kind], path, destination(scope, shelves, path));
    }
  }
  for await (const line of manifestLines(manifest)) {
    signal.throwIfAborted();
    const entry: unknown = JSON.parse(line);
    if (!validEntry(entry)) throw invalidCopy();
    const { path } = entry;
    const kind = categoryOf(path);
    visiting(path);
    if (!entry.sha256) {
      if (kind === 'notes' || path.split('/').length < 3) continue;
      using scope = new FileScope(recoveryRoot(kind));
      await directory(db, job.id, dirs[kind], path, destination(scope, shelves, path));
      continue;
    }
    const key = fileKey(path);
    const part = await db.recoveryPart.findUnique({ where: partId(job.id, key) });
    if (!part?.version || part.path !== path || part.sha256 !== entry.sha256 || part.offset !== BigInt(entry.size))
      throw invalidCopy();
    const staged = childPath(dirs[kind], key);
    if (kind === 'notes') {
      await importNote(db, part, staged, entry, users, shelves);
    } else {
      using scope = new FileScope(recoveryRoot(kind));
      await publish(db, part, staged, destination(scope, shelves, path), entry);
    }
  }
  visiting('manifest.ndjson');
  await verifiedMetadata(db, job.id, dirs.notes, 'manifest.ndjson');
}

// Cancellation is restartable even if the manifests are damaged. Never
// recursively delete a shelf or remove an unrelated item at a planned path.
export async function undoImport(db: PrismaService, job: RecoveryJob) {
  if (!job.mapping) return;
  const mapping = job.mapping as unknown as RecoveryMapping;
  const shelves = new Map(mapping.shelves);
  using scopes = new DisposableStack();
  // An empty staging directory may already be gone. A replaced one must
  // still fail the identity check before any cleanup runs.
  const pendingDir = (kind: 'files' | 'photos') =>
    staging(db, job.id, kind, scopes.use(new FileScope(recoveryRoot(kind))), false);
  const dirs = { files: await pendingDir('files'), photos: await pendingDir('photos') };
  for (const directories of [false, true]) {
    for await (const part of parts(db, job.id, directories)) {
      const kind = categoryOf(part.path);
      if (kind === 'notes') {
        const id = noteFile.exec(part.path)?.[1];
        if (id && part.publishedVersion) await db.note.deleteMany({ where: { id } });
        continue;
      }
      // A pending rename never touched the destination. Its parent could
      // even be the foreign file or symlink that stopped the import.
      const dir = dirs[kind];
      if (!part.publishedVersion && dir) {
        const pending = await stat(childPath(dir, part.key));
        if (pending && (!part.identity || identity(pending) === part.identity)) continue;
      }
      using scope = new FileScope(recoveryRoot(kind));
      let target: string;
      try {
        target = destination(scope, shelves, part.path);
      } catch (error) {
        if (error instanceof NotFoundException) continue;
        throw error;
      }
      const current = await stat(target);
      if (!current || identity(current) !== part.identity) continue;
      if (directories) await rmdir(target);
      else {
        checkPart(current, part);
        await unlink(target);
      }
    }
  }
  const ids = [...shelves.values()].filter((id) => id !== mapping.personalId);
  const accounts = mapping.users.map(([, id]) => id).filter((id) => id !== mapping.ownerId);
  await db.$transaction([
    db.shelf.deleteMany({ where: { id: { in: ids } } }),
    db.user.deleteMany({ where: { id: { in: accounts } } }),
    db.$executeRaw`UPDATE "User" SET "syncReviewId" = NULL WHERE "syncReviewId" = ${job.id}`,
    db.recoveryJob.update({ where: { id: job.id }, data: { mapping: Prisma.DbNull } }),
  ]);
}
