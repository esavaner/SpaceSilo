import { StreamableFile } from '@nestjs/common';
import type { Stats, ReadStream } from 'node:fs';
import { access, constants, lstat, open, readdir, type FileHandle } from 'node:fs/promises';
import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { ZipFile } from 'yazl';
import { Err } from './api-message';
import { FileScope } from './file-scope';
import { resolveStorageGroupPathAsync } from './group-path';
import { numberedFilename } from '@repo/shared/common';

type Entry = { path: string; name: string; stats: Stats };

function validate(path: string) {
  if (
    /[\\:\0]/.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    Buffer.byteLength(path) >= 65535
  ) {
    throw Err.BadRequest('api.filesInvalidPath');
  }
}

export async function createArchive(
  groupId: string,
  selection: { paths: string[] } | { originals: { path: string; originalName: string }[] },
  signal: AbortSignal
) {
  const gallery = 'originals' in selection;
  const entries = new Map<string, Entry>();

  // Validate the entire selection before committing any response headers.
  async function visit(path: string, name: string) {
    signal.throwIfAborted();
    validate(path);
    validate(name);
    if (entries.has(path)) return;
    using scope = new FileScope();
    const entry = gallery ? undefined : scope.entry(groupId, path);
    const resolved = entry?.path ?? (await resolveStorageGroupPathAsync(groupId, path));
    const stats = entry?.stats ?? (await lstat(resolved));
    if (!stats.isFile() && (gallery || !stats.isDirectory())) throw Err.BadRequest('api.filesInvalidPath');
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
      const names = new Set<string>();
      for (const { path, originalName } of selection.originals) {
        if (!path.startsWith(groupId + '/') || originalName.includes('/')) throw Err.BadRequest('api.filesInvalidPath');
        let name = originalName;
        let index = 0;
        while (names.has(name.toLowerCase())) name = numberedFilename(originalName, ++index);
        names.add(name.toLowerCase());
        await visit(path.slice(groupId.length + 1), name);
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
  }

  return streamArchive([...entries.values()], gallery ? 'photos' : 'files', signal, async ({ path }) => {
    using scope = new FileScope();
    const resolved = gallery ? await resolveStorageGroupPathAsync(groupId, path) : scope.entry(groupId, path).path;
    return await open(resolved, 'r');
  });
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
    const handle = await openFile(entry);
    try {
      const actual = await handle.stat();
      if (actual.dev !== stats.dev || actual.ino !== stats.ino || actual.size !== stats.size || output.destroyed) {
        throw new Error('Archive entry changed');
      }
      return handle.createReadStream();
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
