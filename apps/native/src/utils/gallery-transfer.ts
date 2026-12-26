import type { TransferAction, GalleryTransferSnapshot, TransferSession } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { LocalMessageError } from '../i18n/translate';
import { fileSize } from './common';
import { sameShelf, type ShelfLocation } from './shelf-transfers';
import { checkTransfer, TransferRelay, type UpdateTransfer } from './transfer-relay';

export type GalleryTransferItem = ShelfLocation & { mediaId: string; name: string; version: string };
type Endpoint = CoreApiClient['galleryTransfer'];

export function galleryTransferTask(item: GalleryTransferItem, target: ShelfLocation, action: TransferAction) {
  let session: TransferSession | undefined;
  let snapshot: GalleryTransferSnapshot | undefined;
  const relay = new TransferRelay();
  return async (source: Endpoint, destination: Endpoint, signal: AbortSignal, update: UpdateTransfer) => {
    if (sameShelf(item, target)) return update({ status: 'skipped', progress: 100 });
    checkTransfer(signal);
    session ??= await destination.start({ shelfId: target.shelfId, action }, signal);
    const { id, publicKey, maxBytes } = session;
    const { shelfId, mediaId, version } = item;
    const local = item.serverId === target.serverId;
    checkTransfer(signal);
    snapshot ??= await source.snapshot(
      { id, publicKey, shelfId, mediaId, action, version, destinationShelfId: local ? target.shelfId : undefined },
      signal
    );
    const { ticket, ...manifest } = snapshot;
    if (manifest.mediaId !== mediaId || !manifest.entries.length || (action === 'move' && !ticket))
      throw new LocalMessageError('api.file.verificationFailed');
    if (manifest.entries.some((entry) => entry.size > maxBytes)) {
      session = snapshot = undefined;
      throw new LocalMessageError('api.file.tooLarge', { limit: fileSize(maxBytes) });
    }
    if (!local)
      await relay.stage(manifest.entries, {
        id,
        destination,
        signal,
        update,
        read: (path, offset) => source.read({ shelfId, mediaId, fileId: path, offset }, signal),
      });
    checkTransfer(signal);
    update({ status: local ? 'local' : 'verifying' });
    // Never relay the private source ticket. Replaying commit verifies the published
    // bundle again before retrying Trash, including after a lost response.
    const receipt = await destination
      .commit({ ...manifest, id, localShelfId: local ? shelfId : undefined }, signal)
      .catch(relay.onCommitError);
    if (receipt.duplicate) return update({ status: 'skipped', progress: 100 });
    if (!receipt.filePath || receipt.digest !== manifest.digest || !receipt.signature)
      throw new LocalMessageError('api.file.verificationFailed');
    await relay.finish(source, receipt, action === 'move' ? ticket : undefined, signal, update);
    snapshot = undefined;
  };
}
