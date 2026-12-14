import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';

export const DeviceMediaPermissionModal = ({ onOpenSettings }: { onOpenSettings: () => void }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('phone.permission.required')}>
      <ModalTitle>{t('phone.permission.required')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('phone.permission.settingsHelp')}</Text.S>
      <ModalButtons>
        <Button
          onPress={() => {
            closeModal();
            onOpenSettings();
          }}
        >
          {t('phone.openSettings')}
        </Button>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
