import { BadRequestException } from '@nestjs/common';
import koffi from 'koffi';
import fs from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Err, invalidPath } from './api-message';
import { environment } from './env.validation';
import { fileUri, isWithin } from './shelf-path';

const missing = () => Err.NotFound('api.filesFileErrorNotFound');
const kernel = process.platform === 'win32' ? koffi.load('kernel32.dll') : undefined;
const createFile = kernel?.func('intptr_t CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr_t)');
const openWindows = createFile && promisify(createFile.async);
const fileInfo = kernel?.func('int GetFileInformationByHandle(intptr_t, _Out_ void *)');
const closeHandle = kernel?.func('int CloseHandle(intptr_t)');
const moveFile = kernel?.func('int MoveFileW(str16, str16)');
const renameAt =
  process.platform === 'linux' ? koffi.load(null).func('int renameat2(int, str, int, str, unsigned int)') : undefined;

export function childPath(parent: string, name: string, invalid = invalidPath) {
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

function checkMount(key: string, check: () => void) {
  try {
    check();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EEXIST') {
      // eslint-disable-next-line preserve-caught-error -- Keep host paths out of startup diagnostics.
      throw new Error(`${key} must point to an existing directory. Check the path and mount before starting Core.`);
    }
    if (key !== 'WEB_DIST_PATH' && (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')) {
      // eslint-disable-next-line preserve-caught-error -- The original error exposes private storage paths in startup logs.
      throw new Error(
        `${key} must be writable (${code}). Check mount permissions and match STOWFINCH_UID and STOWFINCH_GID to the directory owner.`
      );
    }
    throw error;
  }
}

export function checkStorageRoots({
  filesPath,
  storagePath,
  appDataPath,
  webDistPath,
}: Pick<typeof environment, 'filesPath' | 'storagePath' | 'appDataPath' | 'webDistPath'> = environment) {
  const data = { FILES_PATH: filesPath, STORAGE_PATH: storagePath, APPDATA_PATH: appDataPath };
  const seen = new Map<string, string>();
  for (const [key, root] of Object.entries({ ...data, WEB_DIST_PATH: webDistPath })) {
    if (!root) continue;
    checkMount(key, () => {
      if (key !== 'WEB_DIST_PATH' && process.env.NODE_ENV !== 'production') fs.mkdirSync(root, { recursive: true });
      const real = fs.realpathSync.native(root);
      const { dev, ino } = fs.statSync(root, { bigint: true });
      const id = `${dev}:${ino}`;
      if (seen.has(id) || [...seen.values()].some((dir) => isWithin(dir, real) || isWithin(real, dir))) {
        throw new Error(`${key} must have its own non-overlapping directory`);
      }
      seen.set(id, real);
    });
  }

  // Some Docker mounts accept ordinary writes but cannot safely publish files without overwriting.
  for (const [key, root] of Object.entries(data)) {
    checkMount(key, () => {
      using probe = fs.mkdtempDisposableSync(path.join(root, '_stowfinch-check-'));
      const source = path.join(probe.path, 'source');
      const target = path.join(probe.path, 'target');
      fs.writeFileSync(source, '');
      if (process.platform !== 'linux' || key === 'APPDATA_PATH') return;
      if (fs.existsSync(path.join(probe.path, 'SOURCE'))) throw new Error(`${key} requires case-sensitive storage`);
      try {
        if (!moveExclusive(source, target)) throw new Error('Rename failed');
        fs.writeFileSync(source, '');
        if (moveExclusive(source, target)) throw new Error('Existing file overwritten');
      } catch (cause) {
        throw new Error(`${key} requires a local filesystem supporting renameat2(RENAME_NOREPLACE)`, { cause });
      }
    });
  }
}

function mountId(info: string) {
  const id = /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
  if (!id) throw invalidPath();
  return id;
}

export type FileEntry = { path: string; stats: fs.Stats; mount?: string };

export function assertSameEntry(before: fs.Stats, current: fs.Stats) {
  if (before.dev !== current.dev || before.ino !== current.ino) throw Err.Conflict('api.commonConflict');
}

// An open directory must not follow a move into another shelf. Keep new
// requests out of the source tree while its asynchronous checks are in flight.
const heldDirectories = new Map<number, { count: number; moving: boolean }>();

function trackDirectory(handles: DisposableStack | AsyncDisposableStack, { stats }: FileEntry) {
  if (!stats.isDirectory()) return;
  const held = heldDirectories.get(stats.ino) ?? { count: 0, moving: false };
  if (held.moving) throw Err.Conflict('api.commonConflict');
  held.count++;
  heldDirectories.set(stats.ino, held);
  handles.defer(() => {
    if (--held.count === 0) heldDirectories.delete(stats.ino);
  });
}

export function reserveDirectoryForMove({ stats }: FileEntry) {
  const held = heldDirectories.get(stats.ino);
  if (held?.count !== 1) throw Err.Conflict('api.commonConflict');
  held.moving = true;
}

// O_PATH | O_NOFOLLOW pins even a special file without opening it for I/O.
const pinFlags = 0x200000 | fs.constants.O_NOFOLLOW;
// GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
// Denying delete sharing prevents replacing the entry while using its name.
const windowsFlags = [0x80000000, 3, null, 3, 0x02200000, 0];
const supported = (stat: fs.Stats) => stat.isDirectory() || (stat.isFile() && stat.nlink === 1);

function checkWindowsHandle(handle: number) {
  const info = Buffer.alloc(52); // BY_HANDLE_FILE_INFORMATION
  if (!fileInfo!(handle, info) || info.readUInt32LE() & 0x400) throw invalidPath();
}

// The parent stays pinned until the child and all work using it have closed.
export async function holdChild(
  handles: AsyncDisposableStack,
  parent: FileEntry,
  name: string,
  { required = false, metadataOnly = false } = {}
) {
  try {
    const location = childPath(parent.path, name);
    let entry: FileEntry;
    if (openWindows) {
      const handle = await openWindows(path.toNamespacedPath(location), ...windowsFlags);
      if (handle === -1) {
        if (!required) return;
        await fs.promises.lstat(location);
        throw invalidPath();
      }
      handles.defer(() => closeHandle!(handle));
      checkWindowsHandle(handle);
      entry = { path: location, stats: await fs.promises.lstat(location) };
    } else {
      const handle = handles.use(await fs.promises.open(location, pinFlags));
      const mount = mountId(await fs.promises.readFile('/proc/self/fdinfo/' + handle.fd, 'utf8'));
      if (mount !== parent.mount) throw invalidPath();
      entry = { path: '/proc/self/fd/' + handle.fd, stats: await handle.stat(), mount };
    }
    if (!supported(entry.stats)) throw invalidPath();
    if (!metadataOnly && entry.stats.isDirectory()) {
      trackDirectory(handles, entry);
      // On Linux the directory could have moved between opening the handle
      // and registering its inode. Confirm it is still under the held parent.
      if (!kernel) assertSameEntry(entry.stats, await fs.promises.lstat(location));
    }
    return entry;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (required) throw missing();
      return;
    }
    if (required || !(error instanceof BadRequestException)) throw error;
  }
}

// Metadata-only lookups never traverse a child, even if it is being moved.
export async function visibleStats(parent: FileEntry, name: string) {
  await using handles = new AsyncDisposableStack();
  return (await holdChild(handles, parent, name, { metadataOnly: true }))?.stats;
}

// Each lookup consumes exactly one name below a held parent. Never resolve a
// client path against a descriptor with multiple unchecked components.
export class FileScope {
  private readonly handles = new DisposableStack();

  constructor(private readonly rootPath = environment.filesPath) {}

  [Symbol.dispose]() {
    this.handles.dispose();
  }

  private hold(location: string, parent?: FileEntry): FileEntry {
    if (createFile) {
      const handle = createFile(path.toNamespacedPath(location), ...windowsFlags);
      if (handle === -1) {
        if (!fs.lstatSync(location, { throwIfNoEntry: false })) throw missing();
        throw invalidPath();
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
    if (parent && mount !== parent.mount) throw invalidPath();
    return { path: '/proc/self/fd/' + fd, stats: fs.fstatSync(fd), mount };
  }

  child(parent: FileEntry, name: string) {
    const entry = this.hold(childPath(parent.path, name), parent);
    if (!supported(entry.stats)) throw invalidPath();
    trackDirectory(this.handles, entry);
    return entry;
  }

  root(create = false) {
    const root = path.resolve(this.rootPath);
    if (create) fs.mkdirSync(root, { recursive: true });
    const entry = this.hold(root);
    if (!entry.stats.isDirectory()) throw invalidPath();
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
      throw invalidPath();
    }
    return directory;
  }

  uploads() {
    return this.subdirectory(this.root(true), '_uploads', true);
  }

  trash(create = false) {
    return this.subdirectory(this.root(create), '_trash', create);
  }

  directory(shelfId: string, uri = '', create = false, trash = false) {
    const parts = fileUri(shelfId, uri).split('/').filter(Boolean);
    let parent = trash ? this.trash(create) : this.root(create);
    for (const name of [shelfId, ...parts]) {
      parent = this.subdirectory(parent, name, create);
    }
    return parent;
  }

  entry(shelfId: string, uri: string, trash = false) {
    const { dir, base } = path.posix.parse(fileUri(shelfId, uri));
    const parent = this.directory(shelfId, dir, false, trash);
    return base ? this.child(parent, base) : parent;
  }

  // Gallery paths in the index include the shelf. Never let a stored path select its own shelf.
  storedFile(shelfId: string, storedPath: string) {
    const uri = storedPath.slice(shelfId.length + 1);
    if (!storedPath.startsWith(shelfId + '/') || !uri || fileUri(shelfId, uri) !== uri) throw invalidPath();
    const entry = this.entry(shelfId, uri);
    if (!entry.stats.isFile()) throw invalidPath();
    return entry;
  }
}
