import type { DeviceMediaUploadSession } from '@repo/shared/server';
import { constants, lstatSync, promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { Err } from '@/common/api-message';
import { getStoredMediaPath, hashFile, resolveStoredMediaPath } from '@/common/media-assets';

type Journal = Pick<DeviceMediaUploadSession, 'id' | 'personalGroupId' | 'replacementOriginals' | 'replacementTargets'>;

function paths(journal: Journal) {
  const file = (stored: string, name: string) => {
    const path = resolveStoredMediaPath(journal.personalGroupId, stored);
    // Hidden siblings stay on the same filesystem and out of Gallery scans.
    const scratch = join(dirname(path), `.spacesilo-replace-${journal.id}-${name}`);
    return { stored, path, scratch };
  };
  return {
    originals: journal.replacementOriginals.map((stored, i) => file(stored, `old-${i}`)),
    targets: journal.replacementTargets.map((stored, i) => file(stored, `new-${i}`)),
  };
}

function inspect(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
  return stat;
}

export function planReplacement(
  session: DeviceMediaUploadSession,
  existing: { stemKey: string; files: { path: string }[] },
  targets: string[]
) {
  const plan = {
    replacementStemKey: existing.stemKey,
    replacementOriginals: existing.files
      .map((file) => file.path)
      .filter((stored) => inspect(resolveStoredMediaPath(session.personalGroupId, stored))),
    replacementTargets: targets.map(getStoredMediaPath),
  };
  const files = paths({ ...session, ...plan });
  if ([...files.originals, ...files.targets].some(({ scratch }) => inspect(scratch))) {
    throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
  }
  return plan;
}

async function sync(path: string, flags: 'r' | 'r+') {
  const handle = await fs.open(path, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectories(files: ReturnType<typeof paths>) {
  // Node cannot open directory handles for fsync on Windows.
  if (process.platform === 'win32') return;
  for (const dir of new Set([...files.originals, ...files.targets].map(({ path }) => dirname(path)))) {
    await sync(dir, 'r');
  }
}

export async function publishReplacement(
  journal: Journal,
  sources: string[],
  originals: { path: string; hash: string }[]
) {
  const files = paths(journal);
  for (const [i, { scratch }] of files.targets.entries()) {
    await fs.copyFile(sources[i], scratch, constants.COPYFILE_EXCL);
    await sync(scratch, 'r+');
  }
  // A no-clobber move. Link all originals first so unsupported filesystems
  // and space errors leave every original in place.
  const hashes = new Map(originals.map((file) => [file.path, file.hash]));
  for (const { stored, path, scratch } of files.originals) {
    await fs.link(path, scratch);
    // A user may have changed a file on disk without refreshing the Gallery index.
    if (!inspect(scratch) || (await hashFile(scratch)) !== hashes.get(stored)) {
      throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
    }
  }
  await syncDirectories(files);
  for (const { path, scratch } of files.originals) {
    if (!sameFile(inspect(path), inspect(scratch))) throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
    await fs.unlink(path);
  }
  for (const { path, scratch } of files.targets) await fs.link(scratch, path);
  await syncDirectories(files);
}

function sameFile(a: ReturnType<typeof inspect>, b: ReturnType<typeof inspect>) {
  return a && b && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

export async function recoverReplacementFiles(journal: Journal, committed: boolean, hashes: string[]) {
  const files = paths(journal);
  if (committed) {
    // Never discard the previous originals if the committed files were lost or changed.
    for (const [i, { path }] of files.targets.entries()) {
      if (!inspect(path) || (await hashFile(path)) !== hashes[i]) throw new Error('Committed replacement unavailable');
    }
  } else {
    // Restore every unobstructed component even if another path has been taken.
    const errors: unknown[] = [];
    for (const [i, { path, scratch }] of files.targets.entries()) {
      try {
        // The scratch link proves ownership even if an unrelated file has identical bytes.
        if (!sameFile(inspect(scratch), inspect(path))) continue;
        if ((await hashFile(path)) !== hashes[i]) throw new Error('Published replacement changed');
        await fs.unlink(path);
      } catch (error) {
        errors.push(error);
      }
    }
    for (const { path, scratch } of files.originals) {
      try {
        const backup = inspect(scratch);
        const current = inspect(path);
        if (!backup && !current) throw new Error('Missing replacement backup');
        if (!backup || sameFile(backup, current)) continue;
        await fs.link(scratch, path);
      } catch (error) {
        errors.push(error);
      }
    }
    await syncDirectories(files);
    if (errors.length) throw new AggregateError(errors, 'Could not restore all replacement files');
  }
  for (const { scratch } of [...files.targets, ...files.originals]) {
    await fs.rm(scratch, { force: true });
  }
  await syncDirectories(files);
}
