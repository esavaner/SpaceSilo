import { nonBlankString } from '@repo/shared/common';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useFileActions } from '@/hooks/useFileActions';
import {
  Button,
  EmptyState,
  InputInfo,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import type { FileFolder } from '@/hooks/useFileList';
import { GroupDestinationFields } from '../GroupDestinationFields';

type FileCreateFolderModalProps = {
  folder?: FileFolder;
};

export const FileCreateFolderModal = ({ folder }: FileCreateFolderModalProps) => {
  const { t } = useTranslation();
  const { create, isPending } = useFileActions();
  const { closeModal } = useModal();
  const destination = useUploadDestination({ folder, includeAlbums: false });
  const { targetGroup, isGroupsLoading } = destination;
  const schema = z.object({
    folder: nonBlankString(t('files.folderRequired')),
  });

  const {
    handleSubmit,
    control,
    formState: { isSubmitted },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      folder: t('files.newFolder'),
    },
  });

  const submit = formSubmit(
    handleSubmit,
    (values) => {
      if (!targetGroup || isGroupsLoading) return;

      create({
        newPath: folder?.path ?? '',
        name: values.folder,
        groupId: targetGroup.id,
        serverId: targetGroup.serverId,
      });
    },
    isPending
  );

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.createFolder')}>
      <ModalTitle>{t('files.createFolder')}</ModalTitle>
      {folder ? (
        <Text.S>
          {folder.label} / {folder.path}
        </Text.S>
      ) : (
        <>
          <Text.S color={theme.colors.text.secondary}>{t('files.folderHelp')}</Text.S>
          <GroupDestinationFields destination={destination} groupPlaceholder={t('groups.select')} />
        </>
      )}
      {!targetGroup &&
        (isGroupsLoading ? (
          <Text.S color={theme.colors.text.secondary}>{t('loading')}</Text.S>
        ) : isSubmitted ? (
          <InputInfo error>{t('groups.noWritable')}</InputInfo>
        ) : (
          <EmptyState description={t('groups.noWritable')} />
        ))}
      <FormInput control={control} name="folder" label={t('files.folderName')} {...formInputActions(submit)} />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} loading={isPending} disabled={!!folder && !targetGroup}>
          {t('create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
