import { SecondaryText } from '../layout';
import { Button, Modal, ModalButtons, useModal } from '@repo/shared/native';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

type Props = {
  size?: ComponentProps<typeof Modal>['size'];
  title: string;
  message?: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  confirmDisabled?: boolean;
  onCancel?: () => void;
  onConfirm: () => void | Promise<void>;
};

export const FormModal = ({
  size,
  title,
  message,
  children,
  confirmLabel,
  cancelLabel,
  destructive = false,
  loading: pending = false,
  confirmDisabled = false,
  onCancel,
  onConfirm,
}: Props & { loading?: boolean }) => {
  const { t } = useTranslation();
  const { closeModal, isClosing } = useModal();
  const [submitting, setSubmitting] = useState(false);
  const loading = pending || submitting;

  const submit = () => {
    if (loading || confirmDisabled || isClosing) return;
    const result = onConfirm();
    if (result) {
      setSubmitting(true);
      void result.finally(() => setSubmitting(false));
    }
  };

  return (
    <Modal size={size} closeLabel={t('close')} title={title} disableClickOutside={loading}>
      {message ? <SecondaryText>{message}</SecondaryText> : null}
      {children}
      <ModalButtons>
        <Button variant="secondary" onPress={onCancel ?? closeModal} disabled={loading}>
          {cancelLabel ?? t('cancel')}
        </Button>
        <Button
          variant={destructive ? 'destructive' : 'primary'}
          onPress={submit}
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
  const handleConfirm = () => {
    const result = onConfirm();
    if (result) return result.then(closeModal);
    closeModal();
  };

  return <FormModal {...props} onConfirm={handleConfirm} />;
};
