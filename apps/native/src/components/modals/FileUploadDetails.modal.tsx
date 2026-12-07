import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { FileUploadQueue } from '@/components/FileUploadQueue';
import { useFileUpload } from '@/providers/FileUploadProvider';

export const FileUploadDetailsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { items, uploadedCount, hasActiveUploads, cancelItem, cancelRemaining, retryItem } = useFileUpload();

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('files.upload.details.title')}>
      <ModalTitle>{t('files.upload.details.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t('files.upload.summary.progress', { uploaded: uploadedCount, total: items.length })}
      </Text.S>
      <FileUploadQueue
        items={items}
        uploading={hasActiveUploads}
        onCancel={cancelItem}
        onRetry={retryItem}
      />
      <ModalButtons>
        {hasActiveUploads ? (
          <Button variant="destructive" onPress={cancelRemaining}>
            {t('files.upload.details.cancelRemaining')}
          </Button>
        ) : null}
        <Button variant={hasActiveUploads ? 'secondary' : 'primary'} onPress={closeModal}>
          {t('common.actions.close')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
