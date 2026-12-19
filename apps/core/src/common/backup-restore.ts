import { isRecord, transferChunkSize } from '@repo/shared/common';
import type {
  Backup,
  BackupBrowseResponse,
  BackupRestoreResponse,
  BrowseBackupRequest,
  RestoreBackupRequest,
} from '@repo/shared/server';
import { isHexColor } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { constants, lstatSync, promises as fs } from 'node:fs';
import { posix } from 'node:path';
import { Err } from './api-message';
import type { BackupCall } from './backup-peer';
import {
  listSnapshots,
  snapshotDirectory,
  snapshotEntries,
  snapshotId,
  snapshotPath,
  type SnapshotEntry,
} from './backup-snapshot-store';
import { environment } from './env.validation';
import { assertSameEntry, childPath, FileScope, moveExclusive } from './file-scope';
import { assertValidGroupId, fileUri } from './group-path';
import { hashFile } from './media-assets';
import type { PrismaService } from './prisma.service';

type Entry = Pick<SnapshotEntry, 'path' | 'size' | 'sha256' | 'mtimeMs'>;
type Page = { entries: Entry[]; nextOffset?: number };
type Published = (kind: 'files' | 'photos', groupId: string, size: number) => void;
const pageSize = 100;
const maxNoteBytes = 4 * 1024 * 1024;
const invalid = () => Err.BadRequest('api.filesInvalidPath');
const corrupt = () => Err.Conflict('api.file.verificationFailed');
const noteFile = /^notes\/data\/([a-zA-Z0-9_-]+)\.json$/;
const scratchName = /^\.spacesilo-restore-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.part$/;

// Called before the scheduler starts. Never create a missing source mount or
// remove files belonging to normal uploads, transfers, or user groups.
export async function cleanupInterruptedRestores() {
  for (const root of new Set([environment.filesPath, environment.storagePath])) {
    if (!lstatSync(root, { throwIfNoEntry: false })) continue;
    using scope = new FileScope(root);
    const mounted = scope.root();
    if (!lstatSync(childPath(mounted.path, '_uploads'), { throwIfNoEntry: false })) continue;
    const uploads = scope.child(mounted, '_uploads');
    if (!uploads.stats.isDirectory()) throw invalid();
    for await (const item of await fs.opendir(uploads.path)) {
      if (!item.isFile() || !scratchName.test(item.name)) continue;
      const location = childPath(uploads.path, item.name);
      const stats = await fs.lstat(location);
      if (stats.isFile() && stats.nlink === 1) await fs.unlink(location);
    }
  }
}

function checkPath(path: string) {
  if (typeof path !== 'string') throw invalid();
  if (!path) return;
  snapshotPath('.', path);
  const [kind, groupId, ...parts] = path.split('/');
  if (kind === 'notes') {
    if (path !== 'notes' && path !== 'notes/data' && !noteFile.test(path)) throw invalid();
  } else if (groupId && fileUri(groupId, ...parts) !== parts.join('/')) throw invalid();
}

function selected(path: string, target: string, recursive: boolean) {
  const prefix = target ? target + '/' : '';
  if (recursive) return path === target || path.startsWith(prefix);
  return path.startsWith(prefix) && !path.slice(prefix.length).includes('/');
}

// Keep every directory pinned, including the pair and dated directory.
// Only leaves of published snapshots may have multiple links.
async function readChunk(backup: Backup, snapshot: string, path: string, offset: number) {
  const parts = path.split('/');
  if (parts.length < 3) throw invalid();
  const name = parts.pop()!;
  using scope = new FileScope(environment.storagePath);
  let directory = scope.root();
  for (const part of ['_backups', backup.id, snapshot, ...parts]) {
    directory = scope.child(directory, part);
    if (!directory.stats.isDirectory()) throw invalid();
  }
  const location = childPath(directory.path, name);
  const stats = await fs.lstat(location);
  if (!stats.isFile() || offset >= stats.size) throw corrupt();
  await using file = await fs.open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  assertSameEntry(stats, await file.stat());
  const bytes = Buffer.allocUnsafe(Math.min(transferChunkSize, stats.size - offset));
  const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
  return bytes.subarray(0, bytesRead);
}

export async function receiveRestore(backup: Backup, op: string, data: unknown): Promise<unknown> {
  if (op === 'restore.list') {
    return (await listSnapshots(backup)).map(({ id, sourceCreatedAt }) => ({ id, createdAt: sourceCreatedAt }));
  }
  if (!isRecord(data)) throw invalid();
  const { snapshot, path, offset } = data;
  if (
    typeof snapshot !== 'string' ||
    typeof path !== 'string' ||
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw invalid();
  snapshotDirectory(backup, snapshot);
  checkPath(path);
  if (op === 'restore.chunk') return readChunk(backup, snapshot, path, offset);
  if (op !== 'restore.browse' && op !== 'restore.entries') throw invalid();

  // Use byte offsets into the immutable manifest. A large restore never
  // rescans earlier pages or sends the receiver's private file identities.
  const entries: Entry[] = [];
  let cursor = offset;
  for await (const entry of snapshotEntries(backup, snapshot, offset)) {
    // The writer visits descendants together. Stop once the selection ends.
    if (path && entries.length && !entry.path.startsWith(path + '/')) break;
    if (entry.path !== 'notes/manifest.json' && selected(entry.path, path, op === 'restore.entries')) {
      if (entries.length === pageSize) return { entries, nextOffset: cursor };
      entries.push({ path: entry.path, size: entry.size, sha256: entry.sha256, mtimeMs: entry.mtimeMs });
    }
    cursor += Buffer.byteLength(JSON.stringify(entry)) + 1;
  }
  return { entries };
}

async function page(call: BackupCall, snapshot: string, path: string, offset: number, recursive: boolean) {
  checkPath(path);
  const result = await call<Page>(recursive ? 'restore.entries' : 'restore.browse', { snapshot, path, offset });
  if (!isRecord(result)) throw corrupt();
  const { entries, nextOffset } = result;
  if (!Array.isArray(entries) || entries.length > pageSize) throw corrupt();
  if (nextOffset !== undefined && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || !entries.length))
    throw corrupt();
  for (const entry of entries) {
    if (!isRecord(entry)) throw corrupt();
    checkPath(entry.path);
    if (
      !entry.path ||
      !selected(entry.path, path, recursive) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0 ||
      !Number.isFinite(entry.mtimeMs) ||
      !Number.isFinite(new Date(entry.mtimeMs).getTime()) ||
      (entry.sha256 !== null && (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)))
    )
      throw corrupt();
  }
  return result;
}

export async function browseSnapshots(call: BackupCall, dto: BrowseBackupRequest): Promise<BackupBrowseResponse> {
  if (!dto.snapshot) {
    const list = await call<unknown>('restore.list', {});
    if (!Array.isArray(list)) throw corrupt();
    const snapshots = list.map((item) => {
      if (!isRecord(item)) throw corrupt();
      const { id, createdAt } = item;
      if (
        typeof id !== 'string' ||
        !snapshotId.test(id) ||
        typeof createdAt !== 'string' ||
        !Number.isFinite(Date.parse(createdAt))
      )
        throw corrupt();
      return { id, createdAt };
    });
    return { snapshots, entries: [] };
  }
  if (!snapshotId.test(dto.snapshot)) throw invalid();
  const result = await page(call, dto.snapshot, dto.path ?? '', dto.offset ?? 0, false);
  return {
    snapshots: [],
    entries: result.entries.map(({ path, sha256, size }) => ({
      name: posix.basename(path),
      directory: sha256 === null,
      size,
    })),
    nextOffset: result.nextOffset,
  };
}

// Stage on the destination filesystem, never in the live folder. Verify the
// written bytes before publication, including empty files and JSON notes.
async function download(
  call: BackupCall,
  snapshot: string,
  entry: Entry,
  scope: FileScope,
  cleanup: AsyncDisposableStack
) {
  const staging = childPath(scope.uploads().path, '.spacesilo-restore-' + randomUUID() + '.part');
  await using file = await fs.open(staging, 'wx', 0o600);
  cleanup.defer(() => fs.rm(staging, { force: true }));
  let offset = 0;
  while (offset < entry.size) {
    const bytes = await call<Buffer>('restore.chunk', { snapshot, path: entry.path, offset });
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > Math.min(transferChunkSize, entry.size - offset))
      throw corrupt();
    await file.writeFile(bytes);
    offset += bytes.length;
  }
  await file.utimes(new Date(), new Date(entry.mtimeMs));
  await file.sync();
  if ((await hashFile(staging)) !== entry.sha256) throw corrupt();
  return staging;
}

function parseNote(content: string, path: string) {
  let note: unknown;
  try {
    note = JSON.parse(content);
  } catch {
    throw corrupt();
  }
  if (!isRecord(note)) throw corrupt();
  const { id, groupId, ownerId, title, color, pinned, createdAt, updatedAt } = note;
  if (
    typeof id !== 'string' ||
    noteFile.exec(path)?.[1] !== id ||
    typeof groupId !== 'string' ||
    typeof ownerId !== 'string' ||
    (title !== null && typeof title !== 'string') ||
    (color !== null && (typeof color !== 'string' || !isHexColor(color))) ||
    typeof pinned !== 'boolean' ||
    typeof note.content !== 'string' ||
    !note.content.trim() ||
    typeof createdAt !== 'string' ||
    !Number.isFinite(Date.parse(createdAt)) ||
    typeof updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(updatedAt))
  )
    throw corrupt();
  assertValidGroupId(groupId);
  return {
    id,
    groupId,
    ownerId,
    title,
    color,
    pinned,
    content: note.content,
    createdAt: new Date(createdAt),
    updatedAt: new Date(updatedAt),
  };
}

// A group identifier may have been reused after deletion. Never put its
// former occupants' data into a group created after this snapshot.
function liveGroup(prisma: PrismaService, id: string, date: Date) {
  return prisma.group.findFirst({ where: { id, deletedAt: null, createdAt: { lte: date } }, select: { id: true } });
}

async function restoreNote(prisma: PrismaService, note: ReturnType<typeof parseNote>, replace: boolean, date: Date) {
  const { id, groupId, ownerId, title, content, pinned, color } = note;
  const owner = await prisma.user.findFirst({
    where: { id: ownerId, deletedAt: null, createdAt: { lte: date } },
    select: { id: true },
  });
  if (!owner || !(await liveGroup(prisma, groupId, date))) return false;
  if ((await prisma.note.createMany({ data: [note], skipDuplicates: true })).count) return true;
  if (!replace) return false;
  // Never move a note between groups or sweep unrelated notes on replace.
  const changed = await prisma.note.updateMany({
    where: { id, groupId, ownerId },
    data: { title, content, pinned, color, deletedAt: null },
  });
  return changed.count === 1;
}

async function restoreEntry(
  prisma: PrismaService,
  call: BackupCall,
  dto: RestoreBackupRequest,
  date: Date,
  entry: Entry,
  onFile?: Published
) {
  const [kind, groupId, ...parts] = entry.path.split('/');
  const directory = entry.sha256 === null;
  if (kind === 'notes') {
    if (directory) return;
    if (!noteFile.test(entry.path) || entry.size > maxNoteBytes) throw corrupt();
    using scope = new FileScope();
    await using cleanup = new AsyncDisposableStack();
    const staging = await download(call, dto.snapshot, entry, scope, cleanup);
    const note = parseNote(await fs.readFile(staging, 'utf8'), entry.path);
    return await restoreNote(prisma, note, dto.notes === 'replace', date);
  }
  if (kind !== 'files' && kind !== 'photos') throw invalid();
  if (!groupId && directory) return;
  if (!groupId || (!directory && !parts.length)) return false;
  if (!(await liveGroup(prisma, groupId, date))) return directory ? undefined : false;
  using scope = new FileScope(kind === 'photos' ? environment.storagePath : environment.filesPath);
  if (directory) {
    scope.directory(groupId, parts.join('/'), true);
    return;
  }
  const name = parts.pop()!;
  const parent = scope.directory(groupId, parts.join('/'), true);
  const target = childPath(parent.path, name);
  if (lstatSync(target, { throwIfNoEntry: false })) return false;
  await using cleanup = new AsyncDisposableStack();
  const staging = await download(call, dto.snapshot, entry, scope, cleanup);
  if (!(await liveGroup(prisma, groupId, date)) || !moveExclusive(staging, target)) return false;
  onFile?.(kind, groupId, entry.size);
  return true;
}

export async function restoreBackup(
  prisma: PrismaService,
  call: BackupCall,
  dto: RestoreBackupRequest,
  onFile?: Published
): Promise<BackupRestoreResponse> {
  const { snapshots } = await browseSnapshots(call, {});
  const snapshot = snapshots.find(({ id }) => id === dto.snapshot);
  if (!snapshot) throw Err.NotFound('api.backupsErrorNotFound');
  const date = new Date(snapshot.createdAt);
  const counts = { restored: 0, skipped: 0 };
  let offset: number | undefined = 0;
  do {
    const result = await page(call, dto.snapshot, dto.path, offset, true);
    if (!offset && !result.entries.length) throw Err.NotFound('api.filesFileErrorNotFound');
    for (const entry of result.entries) {
      const restored = await restoreEntry(prisma, call, dto, date, entry, onFile);
      if (restored !== undefined) counts[restored ? 'restored' : 'skipped']++;
    }
    offset = result.nextOffset;
  } while (offset !== undefined);
  return counts;
}
