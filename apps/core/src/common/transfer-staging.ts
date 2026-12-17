import type { StartFileTransferRequest, StartGalleryTransferRequest } from '@repo/shared/common';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Err } from './api-message';
import { purge } from './file-operations';
import { childPath, FileScope, type FileEntry } from './file-scope';
import { fileUri } from './group-path';

type Target = (StartFileTransferRequest & { kind?: 'file' }) | (StartGalleryTransferRequest & { kind: 'gallery' });
type Destination = Target & { userId: string; privateKey: string };
type Publication = { name: string; identity: string; operation: string };
const prefix = 'transfer-';
const busy = new Set<string>();
const lifetime = 24 * 60 * 60 * 1000;

function identity(stats: fs.Stats) {
  return [stats.dev, stats.ino, stats.birthtimeMs].join(':');
}

export function checkedPath(groupId: string, value: string) {
  if (fileUri(groupId, value) !== value) throw Err.BadRequest('api.filesInvalidPath');
  return value;
}

// Only core can write under _uploads. Hold the session and every intermediate
// directory while accessing an untrusted relative path inside the staged item.
export function stagedEntry(scope: FileScope, session: FileEntry, relative: string) {
  const parts = relative ? ['item', ...relative.split('/')] : ['item'];
  const name = parts.pop()!;
  let parent = session;
  for (const part of parts) {
    parent = scope.child(parent, part);
    if (!parent.stats.isDirectory()) throw Err.BadRequest('api.filesInvalidPath');
  }
  return { parent, name, location: childPath(parent.path, name) };
}

export function startStaging(target: Target, userId: string) {
  const id = randomUUID();
  using scope = new FileScope();
  const uploads = scope.uploads();
  const folder = childPath(uploads.path, prefix + id);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const metadata: Destination = {
    ...target,
    userId,
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  fs.mkdirSync(folder, { mode: 0o700 });
  if (target.kind === 'gallery') fs.mkdirSync(childPath(folder, 'item'));
  fs.writeFileSync(childPath(folder, 'target'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 });
  return { id, publicKey: publicKey.export({ format: 'jwk' }).x! };
}

export class TransferStaging {
  constructor(
    readonly folder: FileEntry,
    readonly target: Destination
  ) {}

  get fileTarget() {
    if (this.target.kind === 'gallery') throw Err.Conflict('api.commonConflict');
    return this.target;
  }

  // Write the intended path and filesystem identity BEFORE the exclusive rename.
  // A lost response or a restart must never cause a second numbered copy.
  record(operation: string) {
    return (name: string, source: string) => {
      const intent: Publication = { name, operation, identity: identity(fs.lstatSync(source)) };
      const temp = childPath(this.folder.path, 'next');
      fs.writeFileSync(temp, JSON.stringify(intent), { flush: true });
      const location = childPath(this.folder.path, 'publication');
      fs.renameSync(temp, location);
      return () => fs.unlinkSync(location);
    };
  }

  publication(operation: string): Publication | undefined {
    const location = childPath(this.folder.path, 'publication');
    if (!fs.lstatSync(location, { throwIfNoEntry: false })) return;
    const intent: Publication = JSON.parse(fs.readFileSync(location, 'utf8'));
    if (intent.operation !== operation) throw Err.Conflict('api.commonConflict');
    return intent;
  }

  published(scope: FileScope, operation: string, staged?: string) {
    const intent = this.publication(operation);
    if (!intent) return;
    // The exclusive rename consumes the private staged item. If the original
    // inode is still here, we stopped before it could be published.
    const pending = staged && fs.lstatSync(staged, { throwIfNoEntry: false });
    if (pending && identity(pending) === intent.identity) return;
    const { groupId, newPath } = this.fileTarget;
    const filePath = path.posix.join(newPath, intent.name);
    const entry = scope.entry(groupId, filePath);
    if (identity(entry.stats) !== intent.identity) throw Err.Conflict('api.file.verificationFailed');
    return { filePath, entry };
  }

  assertOpen() {
    if (fs.lstatSync(childPath(this.folder.path, 'publication'), { throwIfNoEntry: false }))
      throw Err.Conflict('api.upload.closed');
  }
}

export async function withStaging<T>(id: string, userId: string, work: (session: TransferStaging) => Promise<T>) {
  const name = prefix + id.toLowerCase();
  if (busy.has(name)) throw Err.Conflict('api.upload.busy');
  busy.add(name);
  try {
    using scope = new FileScope();
    const folder = scope.child(scope.uploads(), name);
    const location = childPath(folder.path, 'target');
    const target: Destination = JSON.parse(await fs.promises.readFile(location, 'utf8'));
    if (target.userId !== userId) throw Err.Forbidden('api.groupsAccessDenied');
    const now = new Date();
    await fs.promises.utimes(location, now, now);
    return await work(new TransferStaging(folder, target));
  } finally {
    busy.delete(name);
  }
}

export async function purgeExpiredTransfers() {
  using scope = new FileScope();
  const uploads = scope.uploads();
  const cutoff = Date.now() - lifetime;
  for await (const { name } of await fs.promises.opendir(uploads.path)) {
    if (!/^transfer-[a-f0-9-]{36}$/.test(name) || busy.has(name)) continue;
    busy.add(name);
    try {
      const folder = childPath(uploads.path, name);
      const target = fs.lstatSync(childPath(folder, 'target'), { throwIfNoEntry: false });
      if ((target ?? fs.lstatSync(folder)).mtimeMs < cutoff) await purge(uploads, name);
    } finally {
      busy.delete(name);
    }
  }
}
