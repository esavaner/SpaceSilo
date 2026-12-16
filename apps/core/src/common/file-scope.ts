import { BadRequestException, NotFoundException } from '@nestjs/common';
import koffi from 'koffi';
import fs from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Err } from './api-message';
import { environment } from './env.validation';
import { assertValidGroupId, fileUri } from './group-path';

const invalid = () => Err.BadRequest('api.filesInvalidPath');
const missing = () => Err.NotFound('api.filesFileErrorNotFound');
const kernel = process.platform === 'win32' ? koffi.load('kernel32.dll') : undefined;
const createFile = kernel?.func('intptr_t CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr_t)');
const openWindows = createFile && promisify(createFile.async);
const fileInfo = kernel?.func('int GetFileInformationByHandle(intptr_t, _Out_ void *)');
const closeHandle = kernel?.func('int CloseHandle(intptr_t)');
const moveFile = kernel?.func('int MoveFileW(str16, str16)');
const renameAt =
  process.platform === 'linux' ? koffi.load(null).func('int renameat2(int, str, int, str, unsigned int)') : undefined;

export function childPath(parent: string, name: string) {
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    /[\\/\0]/.test(name) ||
    (kernel && (/:|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)))
  )
    throw invalid();
  return path.join(parent, name);
}

// The kernel decides whether the name is free in the same operation that publishes the item.
export function moveExclusive(source: string, target: string) {
  // MoveFileW considers an identical source and target a successful no-op.
  if (source === target) return false;
  if (moveFile) {
    if (moveFile(path.toNamespacedPath(source), path.toNamespacedPath(target))) return true;
    if (fs.lstatSync(target, { throwIfNoEntry: false })) return false;
  } else if (renameAt) {
    // AT_FDCWD, RENAME_NOREPLACE
    if (renameAt(-100, source, -100, target, 1) === 0) return true;
    if (koffi.errno() === constants.errno.EEXIST) return false;
  }
  throw Err.Conflict('api.commonConflict');
}

function mountId(info: string) {
  const id = /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
  if (!id) throw invalid();
  return id;
}

export type FileEntry = { path: string; stats: fs.Stats; mount?: string };

// Linux permits renaming a directory while a different request still has it
// open. That request must never be able to follow its handle into another group.
const heldDirectories = new Map<number, number>();

export function assertMovableDirectory({ stats }: FileEntry) {
  if ((heldDirectories.get(stats.ino) ?? 0) > 1) throw Err.Conflict('api.commonConflict');
}

// O_PATH | O_NOFOLLOW pins even a special file without opening it for I/O.
const pinFlags = 0x200000 | fs.constants.O_NOFOLLOW;
// GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
// Denying delete sharing prevents replacing the entry while using its name.
const windowsFlags = [0x80000000, 3, null, 3, 0x02200000, 0];
const supported = (stat: fs.Stats) => stat.isDirectory() || (stat.isFile() && stat.nlink === 1);

function checkWindowsHandle(handle: number) {
  const info = Buffer.alloc(52); // BY_HANDLE_FILE_INFORMATION
  if (!fileInfo!(handle, info) || info.readUInt32LE() & 0x400) throw invalid();
}

// Listing, search and storage scans only need metadata. Release each child
// before yielding its result, while the caller continues to hold the parent.
export async function visibleStats(parent: FileEntry, name: string) {
  try {
    const location = childPath(parent.path, name);
    let stats: fs.Stats;
    if (openWindows) {
      const handle = await openWindows(path.toNamespacedPath(location), ...windowsFlags);
      if (handle === -1) return;
      try {
        checkWindowsHandle(handle);
        stats = await fs.promises.lstat(location);
      } finally {
        closeHandle!(handle);
      }
    } else {
      await using handle = await fs.promises.open(location, pinFlags);
      if (mountId(await fs.promises.readFile('/proc/self/fdinfo/' + handle.fd, 'utf8')) !== parent.mount) return;
      stats = await handle.stat();
    }
    if (supported(stats)) return stats;
  } catch (error) {
    if (!(error instanceof BadRequestException) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// Each lookup consumes exactly one name below a held parent. Never resolve a
// client path against a descriptor with multiple unchecked components.
export class FileScope {
  private readonly handles = new DisposableStack();

  [Symbol.dispose]() {
    this.handles.dispose();
  }

  private hold(location: string, parent?: FileEntry): FileEntry {
    if (createFile) {
      const handle = createFile(path.toNamespacedPath(location), ...windowsFlags);
      if (handle === -1) {
        if (!fs.lstatSync(location, { throwIfNoEntry: false })) throw missing();
        throw invalid();
      }
      this.handles.defer(() => closeHandle!(handle));
      checkWindowsHandle(handle);
      return { path: location, stats: fs.lstatSync(location) };
    }
    if (!renameAt) throw new Error('Unsupported Files platform');
    let fd: number;
    try {
      fd = fs.openSync(location, pinFlags);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missing();
      throw error;
    }
    this.handles.defer(() => fs.closeSync(fd));
    const mount = mountId(fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8'));
    if (parent && mount !== parent.mount) throw invalid();
    const stats = fs.fstatSync(fd);
    if (stats.isDirectory()) {
      const { ino } = stats;
      heldDirectories.set(ino, (heldDirectories.get(ino) ?? 0) + 1);
      this.handles.defer(() => {
        const remaining = heldDirectories.get(ino)! - 1;
        if (remaining) heldDirectories.set(ino, remaining);
        else heldDirectories.delete(ino);
      });
    }
    return { path: '/proc/self/fd/' + fd, stats, mount };
  }

  child(parent: FileEntry, name: string) {
    const entry = this.hold(childPath(parent.path, name), parent);
    if (!supported(entry.stats)) throw invalid();
    return entry;
  }

  visibleChild(parent: FileEntry, name: string) {
    try {
      return this.child(parent, name);
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) return undefined;
      throw error;
    }
  }

  root(create = false) {
    const root = path.resolve(environment.filesPath);
    if (create) fs.mkdirSync(root, { recursive: true });
    const entry = this.hold(root);
    if (!entry.stats.isDirectory()) throw invalid();
    return entry;
  }

  private subdirectory(parent: FileEntry, name: string, create: boolean) {
    if (create) {
      try {
        fs.mkdirSync(childPath(parent.path, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    const directory = this.child(parent, name);
    if (!directory.stats.isDirectory() || (kernel && path.basename(fs.realpathSync.native(directory.path)) !== name)) {
      throw invalid();
    }
    return directory;
  }

  uploads() {
    return this.subdirectory(this.root(true), '_uploads', true);
  }

  trash(create = false) {
    return this.subdirectory(this.root(create), '_trash', create);
  }

  directory(groupId: string, uri = '', create = false, trash = false) {
    assertValidGroupId(groupId);
    let parent = trash ? this.trash(create) : this.root(create);
    for (const name of [groupId, ...fileUri(groupId, uri).split('/').filter(Boolean)]) {
      parent = this.subdirectory(parent, name, create);
    }
    return parent;
  }

  entry(groupId: string, uri: string, trash = false) {
    const { dir, base } = path.posix.parse(fileUri(groupId, uri));
    const parent = this.directory(groupId, dir, false, trash);
    return base ? this.child(parent, base) : parent;
  }
}
