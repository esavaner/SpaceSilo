import { Button, Modal, ModalButtons, ModalTitle, Text, theme } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useState } from 'react';
import { useDeviceMediaUpload, type DeviceMediaUploadCollision } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload, type FileUploadCollision } from '@/providers/FileUploadProvider';
import { useTransfers, type TransferCollision } from '@/providers/TransferProvider';

const Details = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

type UploadCollision = FileUploadCollision | DeviceMediaUploadCollision | TransferCollision;

type UploadCollisionModalProps = {
  collision: UploadCollision;
  onResolve: (action: UploadConflict | 'cancel') => void;
};

const messages = {
  deleted: ['collision.againTitle', 'collision.againHelp'],
  file: ['collision.fileTitle', 'collision.file'],
  transfer: ['collision.fileTitle', 'collision.file'],
  filename: ['collision.photoTitle', 'collision.photo'],
  gallery: ['collision.photoTitle', 'collision.gallery'],
} as const;

export const UploadCollisionModal = ({ collision, onResolve }: UploadCollisionModalProps) => {
  const { t } = useTranslation();
  const deleted = collision.kind === 'deleted';
  const transfer = collision.kind === 'transfer';
  const [titleKey, descriptionKey] = messages[collision.kind];
  const title = t(titleKey);
  const description = t(descriptionKey, { name: collision.name });

  return (
    <Modal
      closeLabel={t('cancel')}
      accessibilityLabel={title}
      disableClickOutside
      onRequestClose={() => onResolve('cancel')}
    >
      <ModalTitle>{title}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{description}</Text.S>
      {transfer && (
        <Details>
          <Text.Label>{t('transfers.sources')}</Text.Label>
          <Text.S>{collision.source}</Text.S>
          <Text.Label>{t('transfers.to')}</Text.Label>
          <Text.S>{collision.destination}</Text.S>
        </Details>
      )}
      {!deleted ? (
        <Details>
          <Text.Label>{t('collision.suggestion')}</Text.Label>
          <Text.S>{collision.suggestedName}</Text.S>
        </Details>
      ) : null}
      <ModalButtons>
        {deleted ? (
          <Button onPress={() => onResolve('replace')}>{t('collision.again')}</Button>
        ) : (
          <>
            <Button onPress={() => onResolve('rename')}>{t('keepBoth')}</Button>
            {!transfer && (
              <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace')}>
                {t('replace')}
              </Button>
            )}
            <Button variant="secondary" onPress={() => onResolve('skip')}>
              {t('skip')}
            </Button>
            {transfer && (
              <Button variant="secondary" onPress={() => onResolve('cancel')}>
                {t('transfers.cancelRemaining')}
              </Button>
            )}
          </>
        )}
      </ModalButtons>
    </Modal>
  );
};

// Keep the same question on screen if another queue encounters a collision.
export function useQueuedCollision() {
  const queues = [useFileUpload(), useDeviceMediaUpload(), useTransfers()];
  const [shown, setShown] = useState<string>();
  const queue =
    (shown && queues.find((entry) => entry.collision?.id === shown)) || queues.find((entry) => entry.collision);
  const collision = queue?.collision;
  if (shown !== collision?.id) setShown(collision?.id);
  if (!queue || !collision) return null;
  return (
    <UploadCollisionModal
      key={collision.id}
      collision={collision}
      onResolve={(choice) => queue.resolveCollision(collision.id, choice)}
    />
  );
}
