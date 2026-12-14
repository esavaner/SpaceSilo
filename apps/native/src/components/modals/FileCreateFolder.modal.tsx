import { FormInput } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useFileActions } from '@/hooks/useFileActions';
import { Button, EmptyState, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields } from '../GroupDestinationFields';
import { toast } from '@repo/shared/native/toast';

type FileCreateFolderModalProps = {
  currentPath?: string;
};

type CreateFolderForm = {
  folder: string;
};

export const FileCreateFolderModal = ({ currentPath = '' }: FileCreateFolderModalProps) => {
  const { t } = useTranslation();
  const { create, isPending } = useFileActions();
  const { closeModal } = useModal();
  const destination = useGroupDestination();
  const { targetGroup, isGroupsLoading } = destination;
  const schema = yup.object().shape({
    folder: yup.string().required(t('files.folderRequired')),
  });

  const { handleSubmit, control } = useForm<CreateFolderForm>({
    resolver: yupResolver(schema),
    defaultValues: {
      folder: t('files.newFolder'),
    },
  });

  const onSubmit = (values: CreateFolderForm) => {
    if (!targetGroup) {
      toast.error(t('groups.noWritable'));
      return;
    }

    create({
      newPath: currentPath,
      name: values.folder,
      groupId: targetGroup.id,
      serverId: targetGroup.serverId,
    });
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.createFolder')}>
      <ModalTitle>{t('files.createFolder')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('files.folderHelp')}</Text.S>
      <GroupDestinationFields destination={destination} groupPlaceholder={t('groups.select')} />
      {!targetGroup &&
        (isGroupsLoading ? (
          <Text.S color={theme.colors.text.secondary}>{t('loading')}</Text.S>
        ) : (
          <EmptyState description={t('groups.noWritable')} />
        ))}
      <FormInput
        control={control}
        name="folder"
        label={t('files.folderName')}
        onSubmitEditing={handleSubmit(onSubmit)}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={handleSubmit(onSubmit)} loading={isPending} disabled={!targetGroup || isGroupsLoading}>
          {t('create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
