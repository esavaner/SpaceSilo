import { Button, Modal, ModalButtons, ModalTitle, Text, theme } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadCollision } from '@/providers/DeviceMediaUploadProvider';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';

const Details = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

type UploadCollision = FileUploadCollision | DeviceMediaUploadCollision;

type UploadCollisionModalProps = {
  collision: UploadCollision;
  onResolve: (action: UploadConflict | 'cancel') => void;
};

const getTranslationPrefix = (collision: UploadCollision) => {
  if (collision.kind === 'file' || collision.kind === 'gallery') {
    return collision.kind === 'gallery' ? 'gallery.uploadModal.collision' : 'files.upload.collision';
  }
  return 'deviceMedia.upload.collision';
};

export const UploadCollisionModal = ({ collision, onResolve }: UploadCollisionModalProps) => {
  const { t } = useTranslation();
  const deleted = collision.kind === 'deleted';
  const translationPrefix = getTranslationPrefix(collision);
  const title = t(deleted ? `${translationPrefix}.backUpAgainTitle` : `${translationPrefix}.title`);
  const description = t(deleted ? `${translationPrefix}.backUpAgainDescription` : `${translationPrefix}.description`, {
    name: collision.name,
  });

  return (
    <Modal
      closeLabel={t(`${translationPrefix}.cancel`)}
      accessibilityLabel={title}
      disableClickOutside
      onRequestClose={() => onResolve('cancel')}
    >
      <ModalTitle>{title}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{description}</Text.S>
      {!deleted ? (
        <Details>
          <Text.Label>{t(`${translationPrefix}.keepName`)}</Text.Label>
          <Text.S>{collision.suggestedName}</Text.S>
        </Details>
      ) : null}
      <ModalButtons>
        {deleted ? (
          <Button onPress={() => onResolve('replace')}>{t(`${translationPrefix}.backUpAgain`)}</Button>
        ) : (
          <>
            <Button onPress={() => onResolve('rename')}>{t(`${translationPrefix}.keepBoth`)}</Button>
            <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace')}>
              {t(`${translationPrefix}.replace`)}
            </Button>
            <Button variant="secondary" onPress={() => onResolve('skip')}>
              {t(`${translationPrefix}.skip`)}
            </Button>
          </>
        )}
      </ModalButtons>
    </Modal>
  );
};
