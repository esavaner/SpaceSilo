import { useEffect, useRef } from 'react';
import { useModal } from '@repo/shared/native';
import { DeviceMediaUploadCollisionModal } from '@/components/modals/DeviceMediaUploadCollision.modal';
import { useDeviceMediaUpload } from '@/providers/DeviceMediaUploadProvider';

export const DeviceMediaUploadCollisionHost = () => {
  const { openModal, closeModal } = useModal();
  const { collision, resolveCollision } = useDeviceMediaUpload();
  const openedCollision = useRef<string | null>(null);

  useEffect(() => {
    if (!collision) {
      openedCollision.current = null;
      return;
    }
    if (openedCollision.current === collision.id) return;
    openedCollision.current = collision.id;
    openModal(
      <DeviceMediaUploadCollisionModal
        collision={collision}
        onResolve={(action) => {
          resolveCollision(collision.id, action);
          closeModal();
        }}
      />
    );
  }, [closeModal, collision, openModal, resolveCollision]);

  return null;
};
