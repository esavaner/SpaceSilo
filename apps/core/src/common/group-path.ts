import * as fs from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { Err } from './api-message';
import { environment } from './env.validation';

const invalidPath = () => Err.BadRequest('api.filesInvalidPath');

function decodeForValidation(value: string): string {
  let decoded = value;
  while (true) {
    const next = decoded.replace(/%(?:25)*([0-9a-f]{2})/gi, (_match, byte: string) =>
      String.fromCharCode(parseInt(byte, 16))
    );
    if (next === decoded) return decoded;
    decoded = next;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const normalizedRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normalizedCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}

export function assertValidGroupId(groupId: string): void {
  const decoded = decodeForValidation(groupId);
  if (
    !groupId ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.startsWith('_') ||
    /[\\/:\0]/.test(decoded) ||
    (process.platform === 'win32' && /[. ]$/.test(decoded))
  ) {
    throw invalidPath();
  }
}

function resolveGroupTarget(rootPath: string, groupId: string, segments: string[]) {
  for (const segment of segments) {
    const decoded = decodeForValidation(segment).replace(/\\/g, '/');
    const parts = decoded.split('/');
    if (
      decoded.startsWith('/') ||
      /^[a-z]:/i.test(decoded) ||
      decoded.includes('\0') ||
      parts.includes('..') ||
      (process.platform === 'win32' && parts.some((part) => part !== '.' && /[. ]$/.test(part)))
    ) {
      throw invalidPath();
    }
  }

  const root = path.resolve(rootPath);
  const groupRoot = path.resolve(root, groupId);
  const target = path.resolve(groupRoot, ...segments.map((segment) => segment.replace(/\\/g, '/')));
  if (groupRoot === root || !isWithin(root, groupRoot) || !isWithin(groupRoot, target)) {
    throw invalidPath();
  }

  return { groupRoot, target, parts: ['', ...path.relative(groupRoot, target).split(path.sep).filter(Boolean)] };
}

function throwInvalidSymlink(error: unknown): never {
  if (error instanceof Error && 'code' in error && ['ENOENT', 'ELOOP', 'ENOTDIR'].includes(String(error.code))) {
    throw invalidPath();
  }
  throw error;
}

function resolveRootGroupPath(rootPath: string, groupId: string, segments: string[]): string {
  const { groupRoot, target, parts } = resolveGroupTarget(rootPath, groupId, segments);
  let current = groupRoot;
  for (const part of parts) {
    if (part) current = path.join(current, part);
    const stats = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stats) break;
    if (
      current === groupRoot &&
      process.platform === 'win32' &&
      !stats.isSymbolicLink() &&
      path.basename(fs.realpathSync.native(groupRoot)) !== groupId
    ) {
      throw invalidPath();
    }
    if (!stats.isSymbolicLink()) continue;
    if (current === groupRoot) throw invalidPath();

    try {
      if (!isWithin(fs.realpathSync.native(groupRoot), fs.realpathSync.native(current))) throw invalidPath();
    } catch (error) {
      throwInvalidSymlink(error);
    }
  }

  return target;
}

async function resolveRootGroupPathAsync(rootPath: string, groupId: string, segments: string[]): Promise<string> {
  const { groupRoot, target, parts } = resolveGroupTarget(rootPath, groupId, segments);
  let current = groupRoot;
  for (const part of parts) {
    if (part) current = path.join(current, part);

    let stats: Awaited<ReturnType<typeof lstat>> | undefined;
    try {
      stats = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        break;
      }
      throw error;
    }

    if (
      current === groupRoot &&
      process.platform === 'win32' &&
      !stats.isSymbolicLink() &&
      path.basename(await realpath(groupRoot)) !== groupId
    ) {
      throw invalidPath();
    }
    if (!stats.isSymbolicLink()) continue;
    if (current === groupRoot) throw invalidPath();

    try {
      const [realRoot, realTarget] = await Promise.all([realpath(groupRoot), realpath(current)]);
      if (!isWithin(realRoot, realTarget)) throw invalidPath();
    } catch (error) {
      throwInvalidSymlink(error);
    }
  }

  return target;
}

export function resolveGroupPath(groupId: string, ...segments: string[]): string {
  assertValidGroupId(groupId);
  return resolveRootGroupPath(environment.filesPath, groupId, segments);
}

export async function resolveGroupPathAsync(groupId: string, ...segments: string[]): Promise<string> {
  assertValidGroupId(groupId);
  return resolveRootGroupPathAsync(environment.filesPath, groupId, segments);
}

// A sibling of the group roots, on the same filesystem for atomic moves.
export function resolveFileTrashPath(groupId: string) {
  assertValidGroupId(groupId);
  const target = resolveRootGroupPath(environment.filesPath, '_trash', [groupId]);
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw invalidPath();
  return target;
}

export function resolveStorageGroupPath(groupId: string, ...segments: string[]): string {
  assertValidGroupId(groupId);
  return resolveRootGroupPath(environment.storagePath, groupId, segments);
}

export async function resolveStorageGroupPathAsync(groupId: string, ...segments: string[]): Promise<string> {
  assertValidGroupId(groupId);
  return resolveRootGroupPathAsync(environment.storagePath, groupId, segments);
}

export function resolveStorageNamespacePath(namespace: string, ...segments: string[]): string {
  if (!namespace.startsWith('_') || namespace.length === 1) {
    throw invalidPath();
  }

  return resolveRootGroupPath(environment.storagePath, namespace, segments);
}
