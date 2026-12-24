import { childFileUri, compareText, type TransferEntry, type TransferManifest } from '@repo/shared/common';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Err } from './api-message';
import { holdChild, type FileEntry } from './file-scope';
import { hashFile } from './media-assets';

export function fileIdentity(stats: fs.Stats) {
  return [stats.dev, stats.ino, stats.birthtimeMs].join(':');
}

export function fileVersion(stats: fs.Stats) {
  return [fileIdentity(stats), stats.mtimeMs, stats.ctimeMs, stats.size].join(':');
}

export function listingVersion(stats: fs.Stats) {
  return createHash('sha256').update(fileVersion(stats)).digest('hex');
}

// Lists and search skip unsupported entries. Transfers must fail closed instead,
// including for an unreadable child inside an otherwise empty directory.
export async function fileManifest(root: FileEntry, signal?: AbortSignal): Promise<TransferManifest> {
  const versions = new Map<string, string>();
  const entries: TransferEntry[] = [];
  async function visit(entry: FileEntry, path: string) {
    signal?.throwIfAborted();
    const version = fileVersion(entry.stats);
    if (versions.has(path)) throw Err.BadRequest('api.filesInvalidPath');
    versions.set(path, version);
    if (entry.stats.isFile()) {
      const sha256 = await hashFile(entry.path, 'sha256', signal);
      entries.push({ path, size: entry.stats.size, sha256 });
    } else {
      entries.push({ path, size: 0, sha256: null });
      for await (const { name } of await fs.promises.opendir(entry.path)) {
        await using handles = new AsyncDisposableStack();
        const child = await holdChild(handles, entry, name, { required: true });
        if (!child) throw Err.Conflict('api.file.sourceChanged');
        await visit(child, childFileUri(path, name));
      }
    }
    if (fileVersion(await fs.promises.stat(entry.path)) !== version) throw Err.Conflict('api.file.sourceChanged');
  }
  await visit(root, '');
  // Directory iteration order and filesystem identities differ across hosts.
  entries.sort((a, b) => compareText(a.path, b.path));
  const content = createHash('sha256');
  const revision = createHash('sha256');
  for (const entry of entries) {
    content.update(JSON.stringify(entry));
    revision.update(JSON.stringify([entry.path, versions.get(entry.path)]));
  }
  const digest = content.digest('hex');
  return { entries, digest, revision: revision.update(digest).digest('hex') };
}
