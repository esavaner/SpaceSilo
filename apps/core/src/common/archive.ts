import { StreamableFile } from '@nestjs/common';
import type { Stats, ReadStream } from 'node:fs';
import { access, constants, open, readdir, type FileHandle } from 'node:fs/promises';
import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { ZipFile } from 'yazl';
import { Err, invalidPath } from './api-message';
import { FileScope, type FileEntry } from './file-scope';
import { fileUri } from './shelf-path';
import { environment } from './env.validation';
import { fileVersion } from './file-manifest';
import { readFileStream } from './stream-file';
import { createArchiveNamer, FILENAME_SEGMENT } from '@repo/shared/common';

type Entry = { path: string; name: string; stats: Stats };

function validate(path: string) {
  if (Buffer.byteLength(path) >= 65535 || path.split('/').some((part) => !FILENAME_SEGMENT.test(part))) {
    throw invalidPath();
  }
}

// Keep only the current parent chain. Each child has its own scope, even when
// thousands of siblings share the same directory.
function archiveFolder(root: string, shelfId: string) {
  let scope: FileScope | undefined;
  let parent: { dir: string; entry: FileEntry } | undefined;
  function close() {
    scope?.[Symbol.dispose]();
    scope = undefined;
    parent = undefined;
  }
  function resolve(child: FileScope, path: string) {
    const { dir, base } = posix.parse(fileUri(shelfId, path));
    if (parent?.dir !== dir) {
      close();
      scope = new FileScope(root);
      parent = { dir, entry: scope.directory(shelfId, dir) };
    }
    return child.child(parent.entry, base);
  }
  return { resolve, close };
}

export async function createArchive(
  shelfId: string,
  selection: { paths: string[] } | { originals: { path: string; originalName: string }[] },
  signal: AbortSignal
) {
  const gallery = 'originals' in selection;
  const root = gallery ? environment.storagePath : environment.filesPath;
  const entries = new Map<string, Entry>();
  const folder = archiveFolder(root, shelfId);

  // Validate the entire selection before committing any response headers.
  async function visit(path: string, name: string) {
    signal.throwIfAborted();
    validate(path);
    validate(name);
    if (entries.has(path)) return;
    using scope = new FileScope(root);
    const { path: resolved, stats } = folder.resolve(scope, path);
    if (!stats.isFile() && (gallery || !stats.isDirectory())) throw invalidPath();
    await access(resolved, constants.R_OK);
    entries.set(path, { path, name, stats });
    if (stats.isDirectory()) {
      for (const child of await readdir(resolved)) {
        await visit(path + '/' + child, name + '/' + child);
      }
    }
  }

  try {
    if (gallery) {
      const entryName = createArchiveNamer();
      for (const { path, originalName } of selection.originals) {
        if (!path.startsWith(shelfId + '/') || originalName.includes('/')) throw invalidPath();
        await visit(path.slice(shelfId.length + 1), entryName(originalName));
      }
    } else {
      const parent = posix.dirname(selection.paths[0]!);
      const siblings = selection.paths.every((path) => posix.dirname(path) === parent);
      for (const path of selection.paths) await visit(path, siblings ? posix.basename(path) : path);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw Err.Forbidden('api.filesInvalidPath');
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw Err.NotFound('api.filesFileErrorNotFound');
    }
    throw error;
  } finally {
    folder.close();
  }

  const archive = streamArchive([...entries.values()], gallery ? 'photos' : 'files', signal, async ({ path }) => {
    using scope = new FileScope(root);
    return await open(folder.resolve(scope, path).path, 'r');
  });
  archive.getStream().once('close', folder.close);
  return archive;
}

// Virtual folders (e.g. albums) have no filesystem stats. Keep only metadata in
// memory and let each caller resolve files within its own access boundary.
export function streamArchive<T extends { name: string; stats?: Stats }>(
  entries: T[],
  filename: 'files' | 'photos' | 'shared',
  signal: AbortSignal,
  openFile: (entry: T) => Promise<FileHandle>
) {
  signal.throwIfAborted();
  for (const { name } of entries) validate(name);
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  const fail = () => output.destroy(new Error('Archive stream interrupted'));
  let current: ReadStream | undefined;
  zip.on('error', fail);
  output.once('close', () => current?.destroy());

  // Open just one file at a time. Recheck its identity in case it changed while queued.
  async function openEntry(entry: T, stats: Stats) {
    signal.throwIfAborted();
    if (output.destroyed) throw new Error('Archive stream interrupted');
    const handle = await openFile(entry);
    try {
      const actual = await handle.stat();
      signal.throwIfAborted();
      if (fileVersion(actual) !== fileVersion(stats) || output.destroyed) {
        throw new Error('Archive entry changed');
      }
      return readFileStream(handle, stats.size, 0, signal);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  // Register directories first so a long run of empty folders never queues behind a file.
  for (const { name, stats } of entries) {
    if (!stats || stats.isDirectory()) zip.addEmptyDirectory(name, { mtime: stats?.mtime });
  }
  for (const entry of entries) {
    const { name, stats } = entry;
    if (stats?.isFile()) {
      const { mtime, size } = stats;
      zip.addReadStreamLazy(name, { mtime, size, compress: false }, (start) => {
        void openEntry(entry, stats)
          .then((input) => {
            current = input;
            input.once('error', fail);
            start(null, input);
          })
          .catch(fail);
      });
    }
  }
  zip.end();
  return new StreamableFile(output, {
    type: 'application/zip',
    disposition: 'attachment; filename="' + filename + '.zip"',
  });
}
