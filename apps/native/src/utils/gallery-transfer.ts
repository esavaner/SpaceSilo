import type { TransferAction, GalleryTransferSnapshot, TransferSession } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { ApiError } from '../api/_client';
import { LocalMessageError } from '../i18n/translate';
import { fileSize } from './common';
import { sameGroup, type GroupLocation } from './group-transfers';
import { checkTransfer, finishTransfer, relayEntries, type UpdateTransfer } from './transfer-relay';

export type GalleryTransferItem = GroupLocation & { mediaId: string; name: string; version: string };
type Endpoint = CoreApiClient['galleryTransfer'];

export function galleryTransferTask(item: GalleryTransferItem, target: GroupLocation, action: TransferAction) {
  let session: TransferSession | undefined;
  let snapshot: GalleryTransferSnapshot | undefined;
  let staged = false;
  let copied = false;
  return async (source: Endpoint, destination: Endpoint, signal: AbortSignal, update: UpdateTransfer) => {
    if (sameGroup(item, target)) return update({ status: 'skipped', progress: 100 });
    checkTransfer(signal);
    session ??= await destination.start({ groupId: target.groupId, action }, signal);
    const { id, publicKey, maxBytes } = session;
    const { groupId, mediaId, version } = item;
    const local = item.serverId === target.serverId;
    checkTransfer(signal);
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
      await relayEntries(manifest.entries, {
        id,
        destination,
        signal,
        update,
        read: (path, offset) => source.read({ groupId, mediaId, fileId: path, offset }, signal),
      });
      staged = true;
    }
    checkTransfer(signal);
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
    await finishTransfer(source, receipt, action === 'move' ? ticket : undefined, signal, update);
    snapshot = undefined;
  };
}
