import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

type ConfirmModalProps = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
};

export const ConfirmModal = ({
  title,
  message,
  confirmLabel,
  destructive = false,
  onConfirm,
}: ConfirmModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();

  const handleConfirm = () => {
    closeModal();
    onConfirm();
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Description>{message}</Description>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button variant={destructive ? 'destructive' : 'primary'} onPress={handleConfirm}>
          {confirmLabel}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
