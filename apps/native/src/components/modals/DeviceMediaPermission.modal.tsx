import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';

export const DeviceMediaPermissionModal = ({ onOpenSettings }: { onOpenSettings: () => void }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('deviceMedia.permission.modal.title')}>
      <ModalTitle>{t('deviceMedia.permission.modal.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('deviceMedia.permission.modal.description')}</Text.S>
      <ModalButtons>
        <Button
          onPress={() => {
            closeModal();
            onOpenSettings();
          }}
        >
          {t('deviceMedia.openSettings')}
        </Button>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
