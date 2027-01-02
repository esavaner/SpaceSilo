import { NotFoundException } from '@nestjs/common';
import {
  childFileUri,
  fileComparator,
  fileExtensionLabel,
  numberedFilename,
  type FileSort,
  type StorageUsage,
} from '@repo/shared/common';
import fs from 'node:fs';
import { Err, invalidPath } from './api-message';
import {
  childPath,
  FileScope,
  holdChild,
  moveExclusive,
  reserveDirectoryForMove,
  visibleStats,
  type FileEntry,
} from './file-scope';

export function inspect(parent: FileEntry, name: string) {
  using scope = new FileScope();
  return scope.child(parent, name).stats;
}

export type RecordPublication = (candidate: string, source: string) => () => void;

export function publish(
  source: string,
  parent: FileEntry,
  name: string,
  directory: boolean,
  rename = true,
  record?: RecordPublication
) {
  for (let index = 0; ; index++) {
    const candidate = numberedFilename(name, index, directory);
    const target = childPath(parent.path, candidate);
    if (record && fs.lstatSync(target, { throwIfNoEntry: false })) {
      if (rename) continue;
      throw Err.Conflict('api.filesUploadCollision');
    }
    const discardIntent = record?.(candidate, source);
    if (moveExclusive(source, target)) return candidate;
    // Another writer won the exclusive rename. Its entry is not ours to replay.
    discardIntent?.();
    if (!rename) throw Err.Conflict('api.filesUploadCollision');
  }
}

// A large copy can occupy a libuv worker for its full duration. Leave room
// in the default four-worker pool for browsing and uploads across requests.
let copySlots = 2;
const waitingCopies: Array<() => void> = [];

async function copyFile(source: string, target: string) {
  if (copySlots) copySlots--;
  else await new Promise<void>((resume) => waitingCopies.push(resume));
  try {
    await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  } finally {
    const next = waitingCopies.shift();
    if (next) next();
    else copySlots++;
  }
}

// Walk one branch at a time. Even a wide folder has only one copy in flight
// and the directory iterator buffers a limited number of names.
export async function prepareTransfer(
  source: FileEntry,
  usage: StorageUsage,
  { copyTo, acrossShelves }: { copyTo?: string; acrossShelves: boolean }
) {
  if (source.stats.isFile()) {
    if (copyTo) await copyFile(source.path, copyTo);
    usage.count++;
    usage.bytes += source.stats.size;
    return;
  }
  if (copyTo) await fs.promises.mkdir(copyTo);
  else reserveDirectoryForMove(source);
  for await (const { name } of await fs.promises.opendir(source.path)) {
    await using handles = new AsyncDisposableStack();
    const child = await holdChild(handles, source, name, { required: acrossShelves });
    if (child) await prepareTransfer(child, usage, { copyTo: copyTo && childPath(copyTo, name), acrossShelves });
  }
}

type ListOptions = {
  entrySort?: FileSort;
  directoriesOnly?: boolean;
  includeFile?: (uri: string) => boolean;
  signal?: AbortSignal;
};

// Traverse one directory at a time, keeping only names between lookups.
export async function* walkShelf(
  shelfId: string,
  options: Pick<ListOptions, 'includeFile' | 'signal'> & { trash?: boolean }
) {
  const directories = [''];
  while (directories.length) {
    options.signal?.throwIfAborted();
    for await (const entry of listEntries(shelfId, directories.pop()!, options)) {
      if (entry.stats.isDirectory()) directories.push(entry.uri);
      yield entry;
    }
  }
}

// Keep the directory open until its iterator closes, including on early return.
export async function* listEntries(
  shelfId: string,
  uri: string,
  { trash = false, required = false, ...options }: ListOptions & { trash?: boolean; required?: boolean } = {}
) {
  using scope = new FileScope();
  let directory: FileEntry;
  try {
    directory = scope.directory(shelfId, uri, false, trash);
  } catch (error) {
    if (!required && error instanceof NotFoundException) return;
    throw error;
  }
  yield* listChildren(directory, uri, options);
}

export async function* listChildren(
  directory: FileEntry,
  uri: string,
  { entrySort, directoriesOnly, includeFile, signal }: ListOptions = {}
) {
  const batch: string[] = [];
  async function* flush() {
    const names = batch.splice(0);
    // Even on failure all lookups must settle before the parent can close.
    const results = await Promise.allSettled(names.map((name) => visibleStats(directory, name)));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      const name = names[index];
      if (result.value) yield { name, stats: result.value, uri: childFileUri(uri, name) };
    }
  }
  // Name and type are known before opening files. Only verified entries count toward the page.
  let entries;
  if (entrySort || directoriesOnly) {
    const children = [];
    for (const entry of await fs.promises.readdir(directory.path, { withFileTypes: true })) {
      if (directoriesOnly && !entry.isDirectory()) continue;
      children.push({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        type: entrySort?.sort === 'type' ? fileExtensionLabel(entry.name) : undefined,
      });
    }
    entries = entrySort ? children.sort(fileComparator(entrySort)) : children;
  } else {
    entries = await fs.promises.opendir(directory.path);
  }
  for await (const entry of entries) {
    signal?.throwIfAborted();
    // Search still needs every directory. Only skip known nonmatching files before opening handles.
    if (includeFile && 'isFile' in entry && entry.isFile() && !includeFile(childFileUri(uri, entry.name))) continue;
    batch.push(entry.name);
    if (batch.length === 16) yield* flush();
  }
  if (batch.length) yield* flush();
}

// Unlinking a leaf cannot follow a link. Never pass a mutable subtree to recursive rm.
export async function purge(
  parent: FileEntry,
  name: string,
  budget?: { remaining: number; removed?: (stats: fs.Stats) => void }
) {
  const target = childPath(parent.path, name);
  try {
    let removed: fs.Stats | undefined;
    let directory = false;
    {
      await using handles = new AsyncDisposableStack();
      const entry = await holdChild(handles, parent, name);
      removed = entry?.stats;
      if (entry?.stats.isDirectory()) {
        directory = true;
        for await (const child of await fs.promises.opendir(entry.path)) {
          await purge(entry, child.name, budget);
          if (budget?.remaining === 0) return;
        }
      } else if (!entry) {
        const stat = await fs.promises.lstat(target);
        removed = stat;
        if (!stat.isSymbolicLink() && !stat.isFile()) throw invalidPath();
      }
    }
    if (directory) await fs.promises.rmdir(target);
    else await fs.promises.unlink(target);
    if (removed) budget?.removed?.(removed);
    if (budget) budget.remaining--;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function checkFileShelf(shelfId: string, trash = false) {
  using scope = new FileScope();
  try {
    scope.directory(shelfId, '', false, trash);
    return true;
  } catch (error) {
    if (!(error instanceof NotFoundException)) throw error;
    return false;
  }
}

export function createFileShelf(shelfId: string) {
  using scope = new FileScope();
  scope.directory(shelfId, '', true);
}

export async function purgeFileShelf(shelfId: string) {
  for (const trash of [false, true]) {
    using scope = new FileScope();
    try {
      checkFileShelf(shelfId, trash);
      await purge(trash ? scope.trash() : scope.root(), shelfId);
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }
  }
}
