import {
  backupCategories,
  recoveryBytes,
  recoveryPublished,
  transferChunkLength,
  type BackupCategory,
} from '@repo/shared/common';
import type { RecoveryJob, RecoveryPart, RecoveryPoint, RecoveryStatus } from '@repo/shared/server';
import { hash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Err, invalidCopy } from './api-message';
import { inspectManifest, manifestLines, validEntry } from './backup-manifest';
import { signedCall } from './backup-peer';
import { readSnapshotChunk } from './backup-restore';
import type { DriveArchive } from './drive-mount';
import { verifyRecovery } from './backup-recovery';
import { environment } from './env.validation';
import { childPath, FileScope } from './file-scope';
import { hashFile, mediaFileVersion } from './media-assets';
import type { PrismaService } from './prisma.service';
import { recoveryPeer, selectedPoint } from './recovery-point';
import { ignoreMissing } from './utils';

export const recoveryRoot = (category: BackupCategory) =>
  ({ files: environment.filesPath, photos: environment.storagePath, notes: environment.appDataPath })[category];
export const categoryOf = (path: string): BackupCategory =>
  path.startsWith('files/') ? 'files' : path.startsWith('photos/') ? 'photos' : 'notes';
export const fileKey = (path: string) =>
  path === 'manifest.ndjson' || path === 'recovery.ndjson' ? path : hash('sha256', path);
export const identity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.birthtimeNs].join(':');
const folder = (id: string) => '_recovery-' + id;

async function freeSpace(directory: string) {
  try {
    const stat = await fs.statfs(directory, { bigint: true });
    const block = stat.frsize || stat.bsize;
    if (block > 0n && stat.bavail >= 0n) return Math.min(Number.MAX_SAFE_INTEGER, Number(block * stat.bavail));
  } catch {
    // Filesystem availability is distinct from a full volume.
  }
  return null;
}

export async function recoveryVolumes() {
  const volumes = new Map<bigint | string, RecoveryStatus['volumes'][number]>();
  for (const category of backupCategories) {
    const directory = recoveryRoot(category);
    const device = await fs.stat(directory, { bigint: true }).then(
      (stat) => stat.dev,
      () => category
    );
    const volume = volumes.get(device) ?? { categories: [], availableBytes: await freeSpace(directory) };
    volume.categories.push(category);
    volumes.set(device, volume);
  }
  return [...volumes.values()];
}

function enough(available: number | null, required: number) {
  if (available === null) throw Err.ServiceUnavailable('api.backup.spaceUnavailable');
  if (available < required) throw Err.ServiceUnavailable('api.backup.lowSpace');
}

export async function checkCapacity(point: RecoveryPoint) {
  for (const { categories, availableBytes } of await recoveryVolumes())
    enough(availableBytes, recoveryBytes(point, categories));
}

export function checkPart(stat: BigIntStats, part: RecoveryPart) {
  if (!stat.isFile() || stat.nlink !== 1n || identity(stat) !== part.identity) throw invalidCopy();
}

// Private, flat names avoid trusting peer paths or recreating a directory
// tree on the wrong volume. Import can move each verified inode in place.
export async function staging(
  db: PrismaService,
  jobId: string,
  category: BackupCategory,
  scope: FileScope,
  create: boolean
) {
  const parent = scope.root();
  const name = folder(jobId);
  const path = childPath(parent.path, name);
  const where = { jobId_key: { jobId, key: category } };
  let dir = await db.recoveryPart.findUnique({ where });
  if (!dir) {
    if (!create) return;
    await fs.mkdir(path, { mode: 0o700 });
    dir = await db.recoveryPart.create({
      data: { jobId, key: category, path: category, identity: identity(await fs.lstat(path, { bigint: true })) },
    });
  }
  const stat = await fs.lstat(path, { bigint: true }).catch(ignoreMissing);
  if (!stat && !create) return;
  if (!stat?.isDirectory() || identity(stat) !== dir.identity) throw invalidCopy();
  return scope.child(parent, name).path;
}

export async function* parts(db: PrismaService, jobId: string, directories?: boolean, category?: BackupCategory) {
  let after = '';
  for (;;) {
    const page = await db.recoveryPart.findMany({
      where: {
        jobId,
        ...(category === 'notes'
          ? { OR: [{ path: { startsWith: 'notes/' } }, { key: { in: ['manifest.ndjson', 'recovery.ndjson'] } }] }
          : category && { path: { startsWith: category + '/' } }),
        key: {
          notIn: [...backupCategories],
          ...(directories ? { startsWith: 'dir-', lt: after || undefined } : { gt: after }),
        },
      },
      orderBy: { key: directories ? 'desc' : 'asc' },
      take: 128,
    });
    if (!page.length) return;
    for (const part of page) if (directories !== false || !part.key.startsWith('dir-')) yield part;
    after = page.at(-1)!.key;
  }
}

export async function removeStaging(db: PrismaService, { id: jobId, phase }: RecoveryJob) {
  for (const category of backupCategories) {
    const scope = new FileScope(recoveryRoot(category));
    const path = join(recoveryRoot(category), folder(jobId));
    try {
      const dir = await staging(db, jobId, category, scope, false);
      if (!dir) continue;
      // Publication moved every file and photo out of staging. Only the
      // note payloads and manifests remain. An unexpected entry blocks rmdir.
      const empty = recoveryPublished(phase) && category !== 'notes';
      for await (const part of empty ? [] : parts(db, jobId, undefined, category)) {
        const file = childPath(dir, part.key);
        const stat = await fs.lstat(file, { bigint: true }).catch(ignoreMissing);
        if (!stat) continue;
        if (part.key.startsWith('dir-')) {
          if (!stat.isDirectory() || (part.identity && identity(stat) !== part.identity)) throw invalidCopy();
          await fs.rmdir(file);
        } else {
          checkPart(stat, part);
          await fs.unlink(file);
        }
      }
    } finally {
      scope[Symbol.dispose]();
    }
    // Never recursively delete an unexpected file or follow a replaced root.
    await fs.rmdir(path);
  }
}

type Payload = { path: string; size: number; sha256: string; mtimeMs?: number };
type ReadChunk = (path: string, offset: number) => Promise<Buffer>;

async function download(
  db: PrismaService,
  jobId: string,
  directory: string,
  { path, size, sha256, mtimeMs }: Payload,
  read: ReadChunk,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const key = fileKey(path);
  const location = childPath(directory, key);
  const where = { jobId_key: { jobId, key } };
  let part = await db.recoveryPart.findUnique({ where });
  if (!part) {
    await using file = await fs.open(location, 'wx', 0o600);
    part = await db.recoveryPart.create({
      data: { jobId, key, path, identity: identity(await file.stat({ bigint: true })) },
    });
  }
  const stat = await fs.lstat(location, { bigint: true });
  checkPart(stat, part);
  if (part.path !== path) throw invalidCopy();
  if (part.version && part.version === mediaFileVersion(stat)) return;
  let offset = Number(part.offset);
  await using file = await fs.open(location, constants.O_RDWR | constants.O_NOFOLLOW);
  checkPart(await file.stat({ bigint: true }), part);
  async function checkpoint(next: number, version: string | null) {
    await db.$transaction([
      db.recoveryPart.update({ where, data: { offset: next, version, sha256: version ? sha256 : null } }),
      db.recoveryJob.update({
        where: { id: jobId },
        data: {
          bytes: { increment: next - offset },
          verified: { increment: Number(!!version) - Number(!!part?.version) },
        },
      }),
    ]);
    offset = next;
  }
  // Bytes written before a lost checkpoint are untrusted. Never append
  // past the durable prefix. A changed verified version must pass SHA again.
  if (stat.size < part.offset) {
    await checkpoint(0, null);
    part.version = null;
  }
  if (Number(stat.size) !== offset) await file.truncate(offset);
  while (offset < size) {
    signal.throwIfAborted();
    const length = transferChunkLength(size, offset);
    enough(await freeSpace(recoveryRoot(categoryOf(path))), length);
    const bytes = await read(path, offset);
    if (!Buffer.isBuffer(bytes) || bytes.length !== length) throw invalidCopy();
    if ((await file.write(bytes, 0, length, offset)).bytesWritten !== length) throw invalidCopy();
    await file.datasync();
    await checkpoint(offset + length, null);
  }
  if (mtimeMs !== undefined) await file.utimes(new Date(), new Date(mtimeMs));
  const version = mediaFileVersion(await file.stat({ bigint: true }));
  if (
    (await hashFile(location, 'sha256', signal)) !== sha256 ||
    mediaFileVersion(await fs.lstat(location, { bigint: true })) !== version
  ) {
    await checkpoint(0, null);
    throw invalidCopy();
  }
  await checkpoint(size, version);
}

export async function stagingDirectories(db: PrismaService, jobId: string, scopes: DisposableStack, create = false) {
  const dirs = {} as Record<BackupCategory, string>;
  for (const category of backupCategories) {
    const scope = scopes.use(new FileScope(recoveryRoot(category)));
    const dir = await staging(db, jobId, category, scope, create);
    if (!dir) throw invalidCopy();
    dirs[category] = dir;
  }
  return dirs;
}

async function recoveryReader(
  job: RecoveryJob,
  signal: AbortSignal,
  drive?: DriveArchive
): Promise<{ point: RecoveryPoint; read: ReadChunk }> {
  if (drive) {
    if (drive.id !== job.backupId) throw invalidCopy();
    return {
      point: await selectedPoint(drive, job, true),
      read: (path, offset) => readSnapshotChunk(drive, job.snapshot, path, offset),
    };
  }
  const call = signedCall(recoveryPeer(job), job.serverUrl, signal);
  return {
    point: await call<RecoveryPoint>('claim', {}),
    read: (path, offset) => call<Buffer>('read', { path, offset }),
  };
}

export async function transferRecovery(db: PrismaService, job: RecoveryJob, signal: AbortSignal, drive?: DriveArchive) {
  const { point, read } = await recoveryReader(job, signal, drive);
  if (!isDeepStrictEqual(point, job.point)) throw invalidCopy();
  using scopes = new DisposableStack();
  const dirs = await stagingDirectories(db, job.id, scopes, true);
  const get = (payload: Payload) => download(db, job.id, dirs[categoryOf(payload.path)], payload, read, signal);
  await get({ path: 'manifest.ndjson', ...point.manifest });
  await get({ path: 'recovery.ndjson', ...point.recovery });
  const manifest = join(dirs.notes, 'manifest.ndjson');
  const summary = await inspectManifest(manifest);
  if (summary?.sha256 !== point.manifest.sha256 || !isDeepStrictEqual(summary.stats, point.stats)) throw invalidCopy();
  for await (const line of manifestLines(manifest)) {
    const entry: unknown = JSON.parse(line);
    if (!validEntry(entry)) throw invalidCopy();
    if (entry.sha256) await get({ path: entry.path, sha256: entry.sha256, size: entry.size, mtimeMs: entry.mtimeMs });
  }
  await db.recoveryJob.update({ where: { id: job.id }, data: { phase: 'verifying' } });
  const verification = verifyRecovery(
    dirs.notes,
    point.capturedAt,
    point.recovery.sha256,
    point.manifest.sha256,
    signal,
    (path) => join(dirs.notes, fileKey(path))
  );
  let step = await verification.next();
  while (!step.done) step = await verification.next(signal);
  const counts = step.value.counts;
  for (const section of ['users', 'shelves', 'albums', 'albumMembers'] as const)
    if (counts[section] !== point[section]) throw invalidCopy();
  for await (const part of parts(db, job.id)) {
    signal.throwIfAborted();
    const stat = await fs.lstat(childPath(dirs[categoryOf(part.path)], part.key), { bigint: true });
    checkPart(stat, part);
    if (mediaFileVersion(stat) !== part.version) throw invalidCopy();
  }
}
