import { Button, Modal, ModalButtons, ModalTitle, Text, theme } from '@repo/shared/native';
import type { UploadConflict } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';

const Details = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

type FileUploadCollisionModalProps = {
  collision: FileUploadCollision;
  onResolve: (action: UploadConflict | 'cancel') => void;
};

export const FileUploadCollisionModal = ({ collision, onResolve }: FileUploadCollisionModalProps) => {
  const { t } = useTranslation();
  return (
    <Modal
      closeLabel={t('files.upload.collision.cancel')}
      accessibilityLabel={t('files.upload.collision.title')}
      disableClickOutside
      onRequestClose={() => onResolve('cancel')}
    >
      <ModalTitle>{t('files.upload.collision.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t('files.upload.collision.description', { name: collision.name })}
      </Text.S>
      <Details>
        <Text.Label>{t('files.upload.collision.keepName')}</Text.Label>
        <Text.S>{collision.suggestedName}</Text.S>
      </Details>
      <ModalButtons>
        <Button onPress={() => onResolve('rename')}>{t('files.upload.collision.keepBoth')}</Button>
        <Button
          variant="destructive"
          disabled={!collision.canReplace}
          onPress={() => onResolve('replace')}
        >
          {t('files.upload.collision.replace')}
        </Button>
        <Button variant="secondary" onPress={() => onResolve('skip')}>
          {t('files.upload.collision.skip')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
