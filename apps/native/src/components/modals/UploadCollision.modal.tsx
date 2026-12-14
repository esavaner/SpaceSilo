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

const messages = {
  deleted: ['collision.againTitle', 'collision.againHelp'],
  file: ['collision.fileTitle', 'collision.file'],
  filename: ['collision.photoTitle', 'collision.photo'],
  gallery: ['collision.photoTitle', 'collision.gallery'],
} as const;

export const UploadCollisionModal = ({ collision, onResolve }: UploadCollisionModalProps) => {
  const { t } = useTranslation();
  const deleted = collision.kind === 'deleted';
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
            <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace')}>
              {t('replace')}
            </Button>
            <Button variant="secondary" onPress={() => onResolve('skip')}>
              {t('skip')}
            </Button>
          </>
        )}
      </ModalButtons>
    </Modal>
  );
};
