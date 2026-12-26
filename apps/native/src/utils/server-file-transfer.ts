import type { TransferAction, CheckFileRequest, TransferSession, TransferSnapshot } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { LocalMessageError } from '../i18n/translate';
import { fileSize } from './common';
import type { FileListItem } from './file-pages';
import { alreadyHere, isFileCollision, type MoveTarget } from './file-transfers';
import { checkTransfer, TransferRelay, type UpdateTransfer } from './transfer-relay';

type Endpoint = CoreApiClient['fileTransfer'];
type Source = Pick<FileListItem, 'name' | 'serverId' | 'shelfId' | 'uri' | 'version' | 'isDirectory'>;
type CheckCollision = (request: CheckFileRequest) => Promise<'rename' | 'skip' | 'cancel' | undefined>;

// One closure per selected item, retained only for this client session.
// Reuse the same destination even when the publication response is lost.
export function fileTransferTask(item: Source, target: MoveTarget, action: TransferAction) {
  let session: TransferSession | undefined;
  let snapshot: TransferSnapshot | undefined;
  const relay = new TransferRelay();
  let conflict: 'rename' | undefined;
  return async (
    source: Endpoint,
    destination: Endpoint,
    signal: AbortSignal,
    update: UpdateTransfer,
    checkCollision: CheckCollision
  ) => {
    if (action === 'move' && alreadyHere(item, target)) return update({ status: 'skipped', progress: 100 });
    checkTransfer(signal);
    const location = { shelfId: target.shelfId, name: item.name, newPath: target.path };
    const resolveName = async () => {
      const choice = await checkCollision({ ...location, isDirectory: item.isDirectory });
      checkTransfer(signal);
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
        if (!isFileCollision(error)) throw error;
        checkTransfer(signal);
        if (!(await resolveName())) return;
        update({ status });
        result = await send();
      }
      if (!result?.filePath) throw new LocalMessageError('api.file.verificationFailed');
      return result;
    };
    const { id, publicKey, maxBytes } = session;
    const origin = { shelfId: item.shelfId, fileUri: item.uri, version: item.version };
    checkTransfer(signal);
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
    await relay.stage(entries, {
      id,
      destination,
      signal,
      update,
      read: (path, offset) =>
        source.read(
          {
            shelfId: item.shelfId,
            action,
            fileUri: path ? item.uri + '/' + path : item.uri,
            offset,
          },
          signal
        ),
    });
    checkTransfer(signal);
    const receipt = await publish('verifying', () =>
      destination.commit({ id, digest, challenge, conflict }, signal)
    ).catch(relay.onCommitError);
    if (!receipt) return;
    if (receipt.digest !== digest) throw new LocalMessageError('api.file.verificationFailed');
    snapshot.entries = [];
    await relay.finish(source, receipt, action === 'move' ? ticket : undefined, signal, update);
    snapshot = undefined;
  };
}
