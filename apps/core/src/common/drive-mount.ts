import { Injectable } from '@nestjs/common';
import { hash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { Err } from './api-message';
import { readMetadata } from './backup-snapshot-store';
import { environment } from './env.validation';
import { moveExclusive } from './file-scope';
import { isWithin } from './shelf-path';
import { ignoreMissing } from './utils';
import { windowsVolume } from './windows-volume';

const parent = '/mnt/stowfinch';
const location = parent + '/drive';
const folder = '.stowfinch';
export const invalidDrive = () => Err.Conflict('api.backup.driveInvalid');
const missing = () => Err.Conflict('api.backup.driveMissing');

export function linuxMount(table: string, id: string) {
  const lines = table
    .trim()
    .split('\n')
    .map((line) => line.split(' '));
  const mounts = lines.filter((fields) => fields[4] === location);
  if (!mounts.length) throw missing();
  const fields = mounts[0];
  const separator = fields.indexOf('-');
  if (
    mounts.length !== 1 ||
    fields[0] !== id ||
    fields[3] !== '/' ||
    separator < 6 ||
    !['ext4', 'xfs', 'ntfs3'].includes(fields[separator + 1]) ||
    !fields[separator + 2]?.startsWith('/dev/') ||
    lines.some((row) => row[4]?.startsWith(location + '/'))
  )
    throw invalidDrive();
  const options = [fields[5], fields[separator + 3]].map((value) => value.split(','));
  const mode = options.some((list) => list.includes('ro')) ? 'ro' : 'rw';
  if (mode === 'rw' && !options.every((list) => list.includes('rw'))) throw invalidDrive();
  return { mode, ntfs: fields[separator + 1] === 'ntfs3' } as const;
}

export type MountedDrive = {
  root: string;
  instance: string;
  ntfs?: boolean;
  mode: 'ro' | 'rw';
  check: () => Promise<void>;
  syncRoot: () => Promise<void>;
};

// The host supplies one child mount. Pin it before inspecting mountinfo. A lazy
// detach can invalidate a job, but cannot redirect writes to the parent or a replacement.
@Injectable()
export class DriveMount {
  async open(handles: AsyncDisposableStack): Promise<MountedDrive> {
    if (windowsVolume) {
      if (!environment.drivePath) throw Err.Conflict('api.backup.driveNotConfigured');
      const mount = windowsVolume.open(environment.drivePath, handles);
      await this.checkRoots(mount.root, mount.dev);
      await mount.check();
      return mount;
    }
    if (process.platform !== 'linux' || !(await fs.lstat(parent).catch(ignoreMissing))?.isDirectory()) {
      throw Err.Conflict('api.backup.driveNotConfigured');
    }
    const handle = handles.use(
      await fs.open(location, constants.O_DIRECTORY | constants.O_NOFOLLOW).catch((error) => {
        ignoreMissing(error);
        throw missing();
      })
    );
    const root = '/proc/self/fd/' + handle.fd;
    const stat = await handle.stat({ bigint: true });
    const info = await fs.readFile('/proc/self/fdinfo/' + handle.fd, 'utf8');
    const id = /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
    if (!id || (await fs.realpath(location)) !== location) throw invalidDrive();
    const readMount = async () => linuxMount(await fs.readFile('/proc/self/mountinfo', 'utf8'), id);
    const mount = await readMount();
    await this.checkRoots(location, stat.dev);
    return {
      root,
      instance: [id, stat.dev, stat.ino, stat.birthtimeNs].join(':'),
      ...mount,
      syncRoot: () => handle.sync(),
      check: async () => {
        if ((await readMount()).mode !== mount.mode) throw invalidDrive();
      },
    };
  }

  private async checkRoots(path: string, dev: bigint) {
    for (const dir of [
      environment.storagePath,
      environment.filesPath,
      environment.appDataPath,
      environment.webDistPath,
    ]) {
      if (!dir) continue;
      const real = await fs.realpath(dir);
      if (isWithin(real, path) || isWithin(path, real) || (await fs.stat(real, { bigint: true })).dev === dev)
        throw invalidDrive();
    }
  }

  async syncDirectory(path: string) {
    if (windowsVolume) return windowsVolume.syncDirectory(path);
    await using directory = await fs.open(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
    await directory.sync();
  }
}

export const revisionOf = (...values: unknown[]) => hash('sha256', JSON.stringify(values));

export async function inspectDrive(mount: MountedDrive) {
  const driveRoot = join(mount.root, folder);
  const dir = await fs.lstat(driveRoot).catch(ignoreMissing);
  if (!dir) {
    const allowed = mount.ntfs ? ['System Volume Information', '$RECYCLE.BIN'] : ['lost+found'];
    const entries = await fs.readdir(mount.root, { withFileTypes: true });
    if (entries.some((entry) => !entry.isDirectory() || !allowed.includes(entry.name)))
      throw Err.Conflict('api.backup.driveNotEmpty');
    return;
  }
  if (!dir.isDirectory()) throw invalidDrive();
  const marker = join(driveRoot, '.drive.json');
  const data = await readMetadata(marker);
  if (
    !data ||
    data.format !== 1 ||
    typeof data.id !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(data.id)
  )
    throw invalidDrive();
  const stat = await fs.lstat(marker, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw invalidDrive();
  const identity = revisionOf(data.id, String(stat.ino), String(stat.birthtimeNs));
  return { id: data.id, identity, driveRoot, pendingDeletion: null, pendingPublication: null };
}

export type DriveArchive = NonNullable<Awaited<ReturnType<typeof inspectDrive>>>;

async function availableBytes(root: string) {
  // Node's statfs strips the trailing slash from a Windows volume GUID root.
  if (windowsVolume && root.startsWith('\\\\?\\Volume{')) return windowsVolume.available(root);
  const space = await fs.statfs(root, { bigint: true }).catch(() => null);
  if (!space || space.bavail < 0n || space.bsize <= 0n) throw Err.ServiceUnavailable('api.backup.spaceUnavailable');
  return Number((space.frsize || space.bsize) * space.bavail);
}

export async function driveSpace(root: string, required = 0) {
  const free = await availableBytes(root);
  if (free < required) throw Err.ServiceUnavailable('api.backup.lowSpace');
  return free;
}

export async function probeDrive(root: string) {
  const file = join(root, '.probe-' + randomUUID());
  await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 });
  try {
    await fs.link(file, file + '.link').catch(() => {
      throw invalidDrive();
    });
    try {
      const original = await fs.lstat(file, { bigint: true });
      const linked = await fs.lstat(file + '.link', { bigint: true });
      if (!linked.isFile() || original.nlink !== 2n || original.ino !== linked.ino || original.dev !== linked.dev)
        throw invalidDrive();
    } finally {
      await fs.unlink(file + '.link');
    }
  } finally {
    await fs.unlink(file);
  }
}

export async function initializeDrive(mount: MountedDrive, disk: DriveMount) {
  await mount.check();
  await using temp = await fs.mkdtempDisposable(join(mount.root, '.register-'));
  await probeDrive(temp.path);
  const id = randomUUID();
  await fs.writeFile(join(temp.path, '.drive.json'), JSON.stringify({ format: 1, id }), {
    flag: 'wx',
    flush: true,
    mode: 0o600,
  });
  await disk.syncDirectory(temp.path);
  await mount.check();
  if (!moveExclusive(temp.path, join(mount.root, folder))) throw invalidDrive();
  await mount.syncRoot();
  const drive = await inspectDrive(mount);
  if (!drive || drive.id !== id) throw invalidDrive();
  return drive;
}
