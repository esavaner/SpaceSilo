import { Button, Modal, ModalButtons, Switch, Text } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import { InsetPanel, SecondaryText } from '../layout';
import { useState } from 'react';
import { useDeviceMediaUpload, type DeviceMediaUploadCollision } from '@/providers/DeviceMediaUploadProvider';
import { useFileUpload, type FileUploadCollision } from '@/providers/FileUploadProvider';
import { useTransfers, type TransferCollision } from '@/providers/TransferProvider';

type UploadCollision = FileUploadCollision | DeviceMediaUploadCollision | TransferCollision;

type UploadCollisionModalProps = {
  collision: UploadCollision & { batchId?: string };
  onResolve: (action: UploadConflict | 'cancel', all?: boolean) => void;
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
  const [all, setAll] = useState(false);
  const deleted = collision.kind === 'deleted';
  const transfer = collision.kind === 'transfer';
  const [titleKey, descriptionKey] = messages[collision.kind];
  const title = t(titleKey);
  const description = t(descriptionKey, { name: collision.name });

  return (
    <Modal closeLabel={t('cancel')} title={title} disableClickOutside onRequestClose={() => onResolve('cancel')}>
      <SecondaryText>{description}</SecondaryText>
      {collision.kind === 'gallery' && collision.rawName && (
        <SecondaryText>{t('collision.rawPair', { name: collision.rawName })}</SecondaryText>
      )}
      {transfer && (
        <InsetPanel>
          <Text.Label>{t('transfers.sources')}</Text.Label>
          <Text.S>{collision.source}</Text.S>
          <Text.Label>{t('transfers.to')}</Text.Label>
          <Text.S>{collision.destination}</Text.S>
        </InsetPanel>
      )}
      {!deleted ? (
        <InsetPanel>
          <Text.Label>{t('collision.suggestion')}</Text.Label>
          <Text.S>{collision.suggestedName}</Text.S>
        </InsetPanel>
      ) : null}
      {collision.batchId && (
        <Switch reverse label={t('collision.all')} info={t('collision.allHelp')} checked={all} onValueChange={setAll} />
      )}
      <ModalButtons>
        {deleted ? (
          <Button onPress={() => onResolve('replace')}>{t('collision.again')}</Button>
        ) : (
          <>
            <Button onPress={() => onResolve('rename', all)}>{t('keepBoth')}</Button>
            {!transfer && (
              <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace', all)}>
                {t('replace')}
              </Button>
            )}
            <Button variant="secondary" onPress={() => onResolve('skip', all)}>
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
      onResolve={(choice, all) => queue.resolveCollision(collision.id, choice, all)}
    />
  );
}
