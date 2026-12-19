import { SecondaryText } from '../layout';
import { Button, Modal, ModalButtons, ModalTitle, useModal } from '@repo/shared/native';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

type Props = {
  title: string;
  message?: string;
  children?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
};

export const FormModal = ({
  title,
  message,
  children,
  confirmLabel,
  destructive = false,
  loading = false,
  confirmDisabled = false,
  disableClickOutside,
  onConfirm,
}: Props & { loading?: boolean; disableClickOutside?: boolean }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title} disableClickOutside={disableClickOutside}>
      <ModalTitle>{title}</ModalTitle>
      {message ? <SecondaryText>{message}</SecondaryText> : null}
      {children}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={loading}>
          {t('cancel')}
        </Button>
        <Button
          variant={destructive ? 'destructive' : 'primary'}
          onPress={() => void onConfirm()}
          loading={loading}
          disabled={confirmDisabled}
        >
          {confirmLabel}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

// Forms close after successful validation and mutation. Simple confirmations can close after the callback.
export const ConfirmModal = ({ onConfirm, ...props }: Props) => {
  const { closeModal } = useModal();
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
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

  return <FormModal {...props} onConfirm={handleConfirm} loading={submitting} disableClickOutside={submitting} />;
};
