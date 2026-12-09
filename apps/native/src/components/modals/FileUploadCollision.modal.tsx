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
  const translationPrefix = collision.kind === 'gallery' ? 'gallery.uploadModal.collision' : 'files.upload.collision';
  return (
    <Modal
      closeLabel={t(`${translationPrefix}.cancel`)}
      accessibilityLabel={t(`${translationPrefix}.title`)}
      disableClickOutside
      onRequestClose={() => onResolve('cancel')}
    >
      <ModalTitle>{t(`${translationPrefix}.title`)}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t(`${translationPrefix}.description`, { name: collision.name })}
      </Text.S>
      <Details>
        <Text.Label>{t(`${translationPrefix}.keepName`)}</Text.Label>
        <Text.S>{collision.suggestedName}</Text.S>
      </Details>
      <ModalButtons>
        <Button onPress={() => onResolve('rename')}>{t(`${translationPrefix}.keepBoth`)}</Button>
        <Button variant="destructive" disabled={!collision.canReplace} onPress={() => onResolve('replace')}>
          {t(`${translationPrefix}.replace`)}
        </Button>
        <Button variant="secondary" onPress={() => onResolve('skip')}>
          {t(`${translationPrefix}.skip`)}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
