import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

type ConfirmModalProps = {
  title: string;
  message?: string;
  children?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  loading?: boolean;
  confirmDisabled?: boolean;
  closeOnConfirm?: boolean;
  onConfirm: () => void | Promise<void>;
};

export const ConfirmModal = ({
  title,
  message,
  children,
  confirmLabel,
  destructive = false,
  loading = false,
  confirmDisabled = false,
  closeOnConfirm = true,
  onConfirm,
}: ConfirmModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const [submitting, setSubmitting] = useState(false);
  const busy = loading || submitting;

  const handleConfirm = async () => {
    if (!closeOnConfirm) {
      onConfirm();
      return;
    }
    const result = onConfirm();
    if (result && typeof result.then === 'function') {
      setSubmitting(true);
      try {
        await result;
      } finally {
        setSubmitting(false);
      }
    }
    closeModal();
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title} disableClickOutside={busy}>
      <ModalTitle>{title}</ModalTitle>
      {message ? <Description>{message}</Description> : null}
      {children}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={busy}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          variant={destructive ? 'destructive' : 'primary'}
          onPress={() => void handleConfirm()}
          loading={busy}
          disabled={confirmDisabled}
        >
          {confirmLabel}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
