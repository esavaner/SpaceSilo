import { NotFoundException } from '@nestjs/common';
import type { StorageUsage } from '@repo/shared/common';
import fs from 'node:fs';
import path from 'node:path';
import { Err } from './api-message';
import {
  assertMovableDirectory,
  childPath,
  FileScope,
  moveExclusive,
  visibleStats,
  type FileEntry,
} from './file-scope';
import { numberedFilename } from './utils';

export function inspect(parent: FileEntry, name: string) {
  using scope = new FileScope();
  return scope.child(parent, name).stats;
}

export function publish(source: string, parent: FileEntry, name: string, directory: boolean, rename = true) {
  for (let index = 0; ; index++) {
    const candidate = numberedFilename(name, index, directory);
    if (moveExclusive(source, childPath(parent.path, candidate))) return candidate;
    if (!rename) throw Err.Conflict('api.filesUploadCollision');
  }
}

// Stage copies privately. For a cross-group move validate and count the whole
// tree before renaming it in one operation. Never move a partially copied tree.
export function prepareTransfer(
  source: FileEntry,
  usage: StorageUsage,
  { copyTo, acrossGroups }: { copyTo?: string; acrossGroups: boolean }
) {
  if (source.stats.isFile()) {
    if (copyTo) fs.copyFileSync(source.path, copyTo, fs.constants.COPYFILE_EXCL);
    usage.count++;
    usage.bytes += source.stats.size;
    return;
  }
  if (copyTo) fs.mkdirSync(copyTo);
  else assertMovableDirectory(source);
  for (const name of fs.readdirSync(source.path)) {
    using scope = new FileScope();
    const child = acrossGroups ? scope.child(source, name) : scope.visibleChild(source, name);
    if (child) prepareTransfer(child, usage, { copyTo: copyTo && childPath(copyTo, name), acrossGroups });
  }
}

// Keep the directory open until its iterator closes, including on early return.
export async function* listEntries(groupId: string, uri: string, { trash = false, required = false } = {}) {
  using scope = new FileScope();
  let directory: FileEntry;
  try {
    directory = scope.directory(groupId, uri, false, trash);
  } catch (error) {
    if (!required && error instanceof NotFoundException) return;
    throw error;
  }
  const batch: string[] = [];
  async function* flush() {
    const names = batch.splice(0);
    // Even on failure all lookups must settle before the parent can close.
    const results = await Promise.allSettled(names.map((name) => visibleStats(directory, name)));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      const name = names[index];
      if (result.value) yield { name, stats: result.value, uri: path.posix.join(uri, name) };
    }
  }
  for await (const { name } of await fs.promises.opendir(directory.path)) {
    batch.push(name);
    if (batch.length === 16) yield* flush();
  }
  if (batch.length) yield* flush();
}

// Unlinking a leaf cannot follow a link. Never pass a mutable subtree to recursive rm.
export async function purge(parent: FileEntry, name: string) {
  const target = childPath(parent.path, name);
  try {
    let directory = false;
    {
      using scope = new FileScope();
      const entry = scope.visibleChild(parent, name);
      if (entry?.stats.isDirectory()) {
        directory = true;
        for (const child of await fs.promises.readdir(entry.path)) await purge(entry, child);
      } else if (!entry) {
        const stat = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!stat) return;
        if (!stat.isSymbolicLink() && !stat.isFile()) throw Err.BadRequest('api.filesInvalidPath');
      }
    }
    if (directory) await fs.promises.rmdir(target);
    else await fs.promises.unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function checkFileGroup(groupId: string, trash = false) {
  using scope = new FileScope();
  try {
    scope.directory(groupId, '', false, trash);
  } catch (error) {
    if (!(error instanceof NotFoundException)) throw error;
  }
}

export function createFileGroup(groupId: string) {
  using scope = new FileScope();
  scope.directory(groupId, '', true);
}

export async function purgeFileGroup(groupId: string) {
  for (const trash of [false, true]) {
    using scope = new FileScope();
    try {
      checkFileGroup(groupId, trash);
      await purge(trash ? scope.trash() : scope.root(), groupId);
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }
  }
}
