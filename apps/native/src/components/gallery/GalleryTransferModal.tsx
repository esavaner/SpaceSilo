import { useState } from 'react';
import { useModal } from '@repo/shared/native';
import { useShelfList } from '@/hooks/useShelfList';
import { useTransfers } from '@/providers/TransferProvider';
import type { ShelfLocation } from '@/utils/shelf-transfers';
import { ShelfTransferModal } from '../ShelfTransfer';
import type { GalleryPhotoItem } from './GalleryBrowserGrid';

type Props = { photos: GalleryPhotoItem[]; onQueued: () => void };

export function GalleryTransferModal({ photos, onQueued }: Props) {
  const { closeModal } = useModal();
  const shelfList = useShelfList();
  const { enqueue } = useTransfers();
  const [target, setTarget] = useState<ShelfLocation>();
  const items = photos.map(({ id, serverId, shelfId, name, version }) => ({
    mediaId: id,
    serverId,
    shelfId,
    name: name ?? id,
    version: version!,
  }));
  return (
    <ShelfTransferModal
      items={items}
      shelfList={shelfList}
      target={target}
      onSelect={setTarget}
      onSubmit={(action, target, labels) => {
        enqueue({ kind: 'gallery', items, action, target, labels });
        onQueued();
        closeModal();
      }}
    />
  );
}
