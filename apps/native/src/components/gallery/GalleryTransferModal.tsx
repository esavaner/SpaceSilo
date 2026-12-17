import { useState } from 'react';
import { useModal } from '@repo/shared/native';
import { useGroupList } from '@/hooks/useGroupList';
import { useTransfers } from '@/providers/TransferProvider';
import type { GroupLocation } from '@/utils/group-transfers';
import { GroupTransferModal } from '../GroupTransfer';
import type { GalleryPhotoItem } from './GalleryBrowserGrid';

type Props = { photos: GalleryPhotoItem[]; onQueued: () => void };

export function GalleryTransferModal({ photos, onQueued }: Props) {
  const { closeModal } = useModal();
  const groupList = useGroupList();
  const { enqueue } = useTransfers();
  const [target, setTarget] = useState<GroupLocation>();
  const items = photos.map(({ id, serverId, groupId, name, version }) => ({
    mediaId: id,
    serverId,
    groupId,
    name: name ?? id,
    version: version!,
  }));
  return (
    <GroupTransferModal
      items={items}
      groupList={groupList}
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
