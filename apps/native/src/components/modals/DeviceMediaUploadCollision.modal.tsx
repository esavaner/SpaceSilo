import { Button, Modal, ModalButtons, ModalTitle, Text, theme } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadCollision } from '@/providers/DeviceMediaUploadProvider';

const Details = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

type DeviceMediaUploadCollisionModalProps = {
  collision: DeviceMediaUploadCollision;
  onResolve: (action: UploadConflict | 'cancel') => void;
};

export const DeviceMediaUploadCollisionModal = ({ collision, onResolve }: DeviceMediaUploadCollisionModalProps) => {
  const { t } = useTranslation();
  const deleted = collision.kind === 'deleted';
  return (
    <Modal
      closeLabel={t('deviceMedia.upload.collision.cancel')}
      accessibilityLabel={t(
        deleted ? 'deviceMedia.upload.collision.backUpAgainTitle' : 'deviceMedia.upload.collision.title'
      )}
      disableClickOutside
      onRequestClose={() => onResolve('cancel')}
    >
      <ModalTitle>
        {t(deleted ? 'deviceMedia.upload.collision.backUpAgainTitle' : 'deviceMedia.upload.collision.title')}
      </ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t(
          deleted ? 'deviceMedia.upload.collision.backUpAgainDescription' : 'deviceMedia.upload.collision.description',
          { name: collision.name }
        )}
      </Text.S>
      {!deleted ? (
        <Details>
          <Text.Label>{t('deviceMedia.upload.collision.keepName')}</Text.Label>
          <Text.S>{collision.suggestedName}</Text.S>
        </Details>
      ) : null}
      <ModalButtons>
        {deleted ? (
          <Button onPress={() => onResolve('replace')}>{t('deviceMedia.upload.collision.backUpAgain')}</Button>
        ) : (
          <>
            <Button onPress={() => onResolve('rename')}>{t('deviceMedia.upload.collision.keepBoth')}</Button>
            <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace')}>
              {t('deviceMedia.upload.collision.replace')}
            </Button>
            <Button variant="secondary" onPress={() => onResolve('skip')}>
              {t('deviceMedia.upload.collision.skip')}
            </Button>
          </>
        )}
      </ModalButtons>
    </Modal>
  );
};
