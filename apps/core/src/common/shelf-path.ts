import * as fs from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { Err } from './api-message';
import { environment } from './env.validation';
import { ignoreMissing } from './utils';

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

export function isWithin(root: string, candidate: string): boolean {
  const normalizedRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normalizedCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}

export function assertValidShelfId(shelfId: string): void {
  const decoded = decodeForValidation(shelfId);
  if (
    !shelfId ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.startsWith('_') ||
    /[\\/:\0]/.test(decoded) ||
    (process.platform === 'win32' && /[. ]$/.test(decoded))
  ) {
    throw invalidPath();
  }
}

function resolveShelfTarget(rootPath: string, shelfId: string, segments: string[]) {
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
  const shelfRoot = path.resolve(root, shelfId);
  const target = path.resolve(shelfRoot, ...segments.map((segment) => segment.replace(/\\/g, '/')));
  if (shelfRoot === root || !isWithin(root, shelfRoot) || !isWithin(shelfRoot, target)) {
    throw invalidPath();
  }

  return { shelfRoot, target, parts: ['', ...path.relative(shelfRoot, target).split(path.sep).filter(Boolean)] };
}

export function fileUri(shelfId: string, ...segments: string[]) {
  assertValidShelfId(shelfId);
  return resolveShelfTarget(environment.filesPath, shelfId, segments).parts.slice(1).join('/');
}

function throwInvalidSymlink(error: unknown): never {
  if (error instanceof Error && 'code' in error && ['ENOENT', 'ELOOP', 'ENOTDIR'].includes(String(error.code))) {
    throw invalidPath();
  }
  throw error;
}

function resolveRootShelfPath(rootPath: string, shelfId: string, segments: string[]): string {
  const { shelfRoot, target, parts } = resolveShelfTarget(rootPath, shelfId, segments);
  let current = shelfRoot;
  for (const part of parts) {
    if (part) current = path.join(current, part);
    const stats = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stats) break;
    if (
      current === shelfRoot &&
      process.platform === 'win32' &&
      !stats.isSymbolicLink() &&
      path.basename(fs.realpathSync.native(shelfRoot)) !== shelfId
    ) {
      throw invalidPath();
    }
    if (!stats.isSymbolicLink()) continue;
    if (current === shelfRoot) throw invalidPath();

    try {
      if (!isWithin(fs.realpathSync.native(shelfRoot), fs.realpathSync.native(current))) throw invalidPath();
    } catch (error) {
      throwInvalidSymlink(error);
    }
  }

  return target;
}

async function resolveRootShelfPathAsync(rootPath: string, shelfId: string, segments: string[]): Promise<string> {
  const { shelfRoot, target, parts } = resolveShelfTarget(rootPath, shelfId, segments);
  let current = shelfRoot;
  for (const part of parts) {
    if (part) current = path.join(current, part);

    const stats = await lstat(current).catch(ignoreMissing);
    if (!stats) break;
    if (
      current === shelfRoot &&
      process.platform === 'win32' &&
      !stats.isSymbolicLink() &&
      path.basename(await realpath(shelfRoot)) !== shelfId
    ) {
      throw invalidPath();
    }
    if (!stats.isSymbolicLink()) continue;
    if (current === shelfRoot) throw invalidPath();

    try {
      const [realRoot, realTarget] = await Promise.all([realpath(shelfRoot), realpath(current)]);
      if (!isWithin(realRoot, realTarget)) throw invalidPath();
    } catch (error) {
      throwInvalidSymlink(error);
    }
  }

  return target;
}

export function resolveStorageShelfPath(shelfId: string, ...segments: string[]): string {
  assertValidShelfId(shelfId);
  return resolveRootShelfPath(environment.storagePath, shelfId, segments);
}

export async function resolveStorageShelfPathAsync(shelfId: string, ...segments: string[]): Promise<string> {
  assertValidShelfId(shelfId);
  return resolveRootShelfPathAsync(environment.storagePath, shelfId, segments);
}

export function resolveStorageNamespacePath(namespace: string, ...segments: string[]): string {
  if (!namespace.startsWith('_') || namespace.length === 1) {
    throw invalidPath();
  }

  return resolveRootShelfPath(environment.storagePath, namespace, segments);
}
