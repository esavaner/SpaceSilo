import type { GalleryTransferSnapshot, TransferSession } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { ApiError } from '../api/_client';
import { LocalMessageError } from '../i18n/translate';
import { fileSize } from './common';
import { sameGroup, type GroupLocation, type TransferAction } from './group-transfers';
import type { TransferProgress } from './server-file-transfer';
import { relayEntries } from './transfer-relay';

export type GalleryTransferItem = GroupLocation & { mediaId: string; name: string; version: string };
type Endpoint = CoreApiClient['galleryTransfer'];

export function galleryTransferTask(item: GalleryTransferItem, target: GroupLocation, action: TransferAction) {
  let session: TransferSession | undefined;
  let snapshot: GalleryTransferSnapshot | undefined;
  let staged = false;
  let copied = false;
  return async (
    source: Endpoint,
    destination: Endpoint,
    signal: AbortSignal,
    update: (patch: Partial<TransferProgress>) => void
  ) => {
    const check = () => {
      if (signal.aborted) throw new LocalMessageError('transfers.status.canceled');
    };
    if (sameGroup(item, target)) return update({ status: 'skipped', progress: 100 });
    check();
    session ??= await destination.start({ groupId: target.groupId, action }, signal);
    const { id, publicKey, maxBytes } = session;
    const { groupId, mediaId, version } = item;
    const local = item.serverId === target.serverId;
    check();
    snapshot ??= await source.snapshot(
      { id, publicKey, groupId, mediaId, action, version, destinationGroupId: local ? target.groupId : undefined },
      signal
    );
    const { ticket, ...manifest } = snapshot;
    if (manifest.mediaId !== mediaId || !manifest.entries.length || (action === 'move' && !ticket))
      throw new LocalMessageError('api.file.verificationFailed');
    if (manifest.entries.some((entry) => entry.size > maxBytes)) {
      session = snapshot = undefined;
      throw new LocalMessageError('api.file.tooLarge', { limit: fileSize(maxBytes) });
    }
    if (!local && !staged) {
      update({ status: 'relaying' });
      await relayEntries(manifest.entries, {
        signal,
        prepare: ({ path, sha256, size }) => destination.prepare({ id, path, sha256, size }, signal),
        read: ({ path }, offset) => source.read({ groupId, mediaId, fileId: path, offset }, signal),
        write: ({ path }, offset, bytes) => destination.write({ id, path, offset }, bytes, signal),
        progress: (progress) => update({ progress }),
      });
      staged = true;
    }
    check();
    update({ status: local ? 'local' : 'verifying' });
    // Never relay the private source ticket. Replaying commit verifies the published
    // bundle again before retrying Trash, including after a lost response.
    const receipt = await destination
      .commit({ ...manifest, id, localGroupId: local ? groupId : undefined }, signal)
      .catch((error) => {
        if (!copied && error instanceof ApiError && error.responseBody?.message === 'api.file.verificationFailed')
          staged = false;
        throw error;
      });
    if (receipt.duplicate) return update({ status: 'skipped', progress: 100 });
    if (!receipt.filePath || receipt.digest !== manifest.digest || !receipt.signature)
      throw new LocalMessageError('api.file.verificationFailed');
    copied = true;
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
