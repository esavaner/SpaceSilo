import {
  getMediaFileStem,
  storedComponentRole,
  type CommitGalleryTransferRequest,
  type Media,
  type MediaFile,
} from '@repo/shared/common';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { Err } from './api-message';
import { asStoredMetadata } from './captured-at';
import { fileVersion } from './file-manifest';
import { childPath, moveExclusive } from './file-scope';
import {
  getStemKeyForStoredFile,
  getUploadDirectory,
  hashFile,
  isIgnoredFile,
  resolveStoredMediaPath,
} from './media-assets';
import { resolveStorageGroupPath } from './group-path';

type Item = Media & { files: MediaFile[] };
type Manifest = Pick<CommitGalleryTransferRequest, 'mediaId' | 'capturedAt' | 'captureDateEdited' | 'entries'>;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const invalidCopy = () => Err.Conflict('api.file.verificationFailed');
export const changed = () => Err.Conflict('api.file.sourceChanged');
const incomplete = () => Err.Conflict('api.photo.transferIncomplete');

export function galleryDigest({ mediaId, capturedAt, captureDateEdited, entries }: Manifest) {
  return hash([
    mediaId,
    capturedAt,
    captureDateEdited,
    entries.map(({ path, name, role, size, sha256 }) => [path, name, role, size, sha256]),
  ]);
}

// The indexed main path is authoritative, even when a later upload promoted an image over a sidecar.
export function describeMedia(item: Item) {
  const main = item.files.find((file) => file.path === item.path);
  if (!main || main.hash !== item.hash) throw incomplete();
  const files = [main, ...item.files.filter((file) => file !== main)];
  const locations: string[] = [];
  const versions: string[] = [];
  const entries = files.map((file) => {
    const location = resolveStoredMediaPath(item.groupId, file.path);
    const stats = fs.lstatSync(location, { throwIfNoEntry: false });
    if (!file.available || !stats?.isFile() || stats.nlink !== 1 || BigInt(stats.size) !== file.size)
      throw incomplete();
    locations.push(location);
    versions.push(fileVersion(stats));
    return {
      path: file.id,
      name: file.originalName,
      role: file === main || file.role === 'main' ? storedComponentRole(file.originalName, file === main) : file.role,
      size: stats.size,
      sha256: file.hash,
    };
  });
  const manifest = {
    mediaId: item.id,
    capturedAt: item.capturedAt.toISOString(),
    captureDateEdited: asStoredMetadata(item.metadata).captureDateEdited === true,
    entries,
  };
  const digest = galleryDigest(manifest);
  const revision = hash([digest, item.updatedAt, files.map((file) => file.path), versions]);
  return { manifest, digest, revision, locations };
}

export async function verifyMedia(item: Item, dto: Manifest, signal: AbortSignal) {
  const { manifest, locations, revision } = describeMedia(item);
  const components = ({ entries }: Manifest) =>
    entries.map(({ role, sha256, size }) => JSON.stringify([role, sha256, size])).sort();
  if (item.deletedAt || JSON.stringify(components(manifest)) !== JSON.stringify(components(dto)))
    throw Err.Conflict('api.photo.transferConflict');
  for (const [index, location] of locations.entries()) {
    if ((await hashFile(location, 'sha256', signal)) !== manifest.entries[index].sha256) throw invalidCopy();
  }
  if (describeMedia(item).revision !== revision) throw changed();
  return revision;
}

function componentNames({ entries }: Manifest) {
  const stem = getMediaFileStem(entries[0].name);
  if (!stem || stem === '.' || stem === '..' || entries[0].role !== 'main') throw incomplete();
  const suffixes = entries.map(({ name, role }, index) => {
    if (isIgnoredFile(name) || /[\\/:\0]/.test(name) || (index && role === 'main')) throw incomplete();
    const base = getMediaFileStem(name);
    if (!base || base === '.' || base === '..') throw incomplete();
    return name.slice(base.length);
  });
  if (
    new Set(suffixes.map((suffix) => suffix.toLowerCase())).size !== entries.length ||
    new Set(entries.map((entry) => entry.path)).size !== entries.length
  )
    throw incomplete();
  return { stem, suffixes };
}

// Copy into ignored files on the destination volume. Only publish complete, verified
// components and roll back just this item's exclusive creations if indexing fails.
export async function publishMedia(
  groupId: string,
  dto: Manifest,
  sources: string[],
  signal: AbortSignal,
  occupied: (stemKey: string) => Promise<boolean>,
  rollback: AsyncDisposableStack
) {
  const { stem, suffixes } = componentNames(dto);
  const date = new Date(dto.capturedAt);
  const directory = getUploadDirectory(groupId, date);
  await fs.promises.mkdir(directory, { recursive: true });
  const created: string[] = [];
  rollback.defer(async () => {
    await Promise.all(created.map((location) => fs.promises.rm(location, { force: true })));
  });
  for (const [i, source] of sources.entries()) {
    signal.throwIfAborted();
    const entry = dto.entries[i];
    const stats = fs.lstatSync(source, { throwIfNoEntry: false });
    if (!stats?.isFile() || stats.size !== entry.size) throw invalidCopy();
    const temp = childPath(getUploadDirectory(groupId, date), '.spacesilo-transfer-' + randomUUID());
    await fs.promises.copyFile(source, temp, fs.constants.COPYFILE_EXCL);
    created.push(temp);
    if ((await fs.promises.stat(temp)).size !== entry.size || (await hashFile(temp, 'sha256', signal)) !== entry.sha256)
      throw invalidCopy();
  }

  // An unindexed sidecar also reserves the entire stem, regardless of extension.
  const taken = new Set((await fs.promises.readdir(directory)).map((name) => getMediaFileStem(name).toLowerCase()));
  for (let number = 0; ; number++) {
    const base = number ? stem + ' (' + number + ')' : stem;
    if (taken.has(base.toLowerCase())) continue;
    const names = suffixes.map((suffix) => base + suffix);
    const paths = names.map((name) => childPath(getUploadDirectory(groupId, date), name));
    const key = getStemKeyForStoredFile(paths[0], resolveStorageGroupPath(groupId));
    if (await occupied(key)) continue;
    signal.throwIfAborted();
    return paths.map((filePath, i) => {
      if (!moveExclusive(created[i], filePath)) throw Err.Conflict('api.photosUploadCollision');
      created[i] = filePath;
      const { sha256, size, role } = dto.entries[i];
      return { originalName: names[i], filePath, modifiedAt: fs.statSync(filePath).mtime, role, hash: sha256, size };
    });
  }
}
