import type { CheckFileRequest, TransferSession, TransferSnapshot } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { ApiError } from '../api/_client';
import { LocalMessageError } from '../i18n/translate';
import { fileSize } from './common';
import type { FileListItem } from './file-pages';
import { alreadyHere, type MoveTarget } from './file-transfers';
import type { TransferAction } from './group-transfers';
import { relayEntries } from './transfer-relay';

export type TransferStatus =
  | 'queued'
  | 'checking'
  | 'collision'
  | 'relaying'
  | 'verifying'
  | 'cleaning'
  | 'local'
  | 'copied'
  | 'moved'
  | 'skipped'
  | 'failed'
  | 'canceled';

export type TransferProgress = {
  status: TransferStatus;
  progress: number;
  filePath?: string;
  error?: unknown;
};

type Endpoint = CoreApiClient['fileTransfer'];
type Source = Pick<FileListItem, 'name' | 'serverId' | 'groupId' | 'uri' | 'version' | 'isDirectory'>;
type CheckCollision = (request: CheckFileRequest) => Promise<'rename' | 'skip' | 'cancel' | undefined>;

// One closure per selected item, retained only for this client session.
// Reuse the same destination even when the publication response is lost.
export function fileTransferTask(item: Source, target: MoveTarget, action: TransferAction) {
  let session: TransferSession | undefined;
  let snapshot: TransferSnapshot | undefined;
  let staged = false;
  let copied = false;
  let conflict: 'rename' | undefined;
  return async (
    source: Endpoint,
    destination: Endpoint,
    signal: AbortSignal,
    update: (patch: Partial<TransferProgress>) => void,
    checkCollision: CheckCollision
  ) => {
    const check = () => {
      if (signal.aborted) throw new LocalMessageError('transfers.status.canceled');
    };
    if (action === 'move' && alreadyHere(item, target)) return update({ status: 'skipped', progress: 100 });
    check();
    const location = { groupId: target.groupId, name: item.name, newPath: target.path };
    const resolveName = async () => {
      const choice = await checkCollision({ ...location, isDirectory: item.isDirectory });
      check();
      if (choice === 'skip' || choice === 'cancel') {
        update(choice === 'skip' ? { status: 'skipped', progress: 100 } : { status: 'canceled' });
        return false;
      }
      conflict = choice;
      return true;
    };
    if (!session) {
      if (!(await resolveName())) return;
      update({ status: 'checking' });
      session = await destination.start({ ...location, action }, signal);
    }
    // On retry the destination might already have published this item. Let it
    // replay its receipt before asking about a name that could be our own.
    const publish = async <T extends { filePath: string }>(status: 'local' | 'verifying', send: () => Promise<T>) => {
      let result: T;
      update({ status });
      try {
        result = await send();
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.status !== 409 ||
          error.responseBody?.message !== 'api.filesUploadCollision'
        )
          throw error;
        check();
        if (!(await resolveName())) return;
        update({ status });
        result = await send();
      }
      if (!result?.filePath) throw new LocalMessageError('api.file.verificationFailed');
      return result;
    };
    const { id, publicKey, maxBytes } = session;
    const origin = { groupId: item.groupId, fileUri: item.uri, version: item.version };
    check();
    if (item.serverId === target.serverId) {
      const result = await publish('local', () => destination.local({ id, ...origin, conflict }, signal));
      if (result) update({ status: action === 'move' ? 'moved' : 'copied', filePath: result.filePath, progress: 100 });
      return;
    }

    if (!snapshot) {
      const current = await source.snapshot({ id, publicKey, action, ...origin }, signal);
      if (current.entries.some((entry) => entry.size > maxBytes)) {
        // No bytes have been sent. A retry can pick up a changed server limit.
        session = undefined;
        throw new LocalMessageError('api.file.tooLarge', { limit: fileSize(maxBytes) });
      }
      snapshot = current;
    }
    const { entries, challenge, digest, ticket } = snapshot;
    if (action === 'move' && !ticket) throw new LocalMessageError('api.file.verificationFailed');
    if (!staged) {
      update({ status: 'relaying' });
      await relayEntries(entries, {
        signal,
        prepare: (entry) => destination.prepare({ id, ...entry }, signal),
        read: ({ path }, offset) =>
          source.read(
            {
              groupId: item.groupId,
              action,
              fileUri: path ? item.uri + '/' + path : item.uri,
              offset,
            },
            signal
          ),
        write: ({ path }, offset, bytes) => destination.write({ id, path, offset }, bytes, signal),
        progress: (progress) => update({ progress }),
      });
      staged = true;
    }
    check();
    const receipt = await publish('verifying', () =>
      destination.commit({ id, digest, challenge, conflict }, signal)
    ).catch((error) => {
      if (!copied && error instanceof ApiError && error.responseBody?.message === 'api.file.verificationFailed')
        staged = false;
      throw error;
    });
    if (!receipt) return;
    if (receipt.digest !== digest) throw new LocalMessageError('api.file.verificationFailed');
    copied = true;
    snapshot.entries = [];
    update({ filePath: receipt.filePath, progress: 100, status: action === 'copy' ? 'copied' : 'cleaning' });
    if (action === 'move' && ticket) {
      check();
      const result = await source.complete({ ticket, signature: receipt.signature }, signal);
      if (!result.moved) throw new LocalMessageError('api.file.verificationFailed');
      update({ status: 'moved' });
    }
    snapshot = undefined;
  };
}
