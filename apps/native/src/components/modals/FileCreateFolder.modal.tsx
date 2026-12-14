import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useFileActions } from '@/hooks/useFileActions';
import { Button, EmptyState, Input, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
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
    folder: yup.string().required(t('files.createFolder.validation.folderRequired')),
  });

  const {
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<CreateFolderForm>({
    resolver: yupResolver(schema),
    defaultValues: {
      folder: t('files.createFolder.defaultName'),
    },
  });

  const onSubmit = (values: CreateFolderForm) => {
    if (!targetGroup) {
      toast.error(t('noWritableGroups'));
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
    <Modal closeLabel={t('close')} accessibilityLabel={t('createFolder')}>
      <ModalTitle>{t('createFolder')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('files.createFolder.description')}</Text.S>
      <GroupDestinationFields destination={destination} groupPlaceholder={t('selectGroup')} />
      {!targetGroup &&
        (isGroupsLoading ? (
          <Text.S color={theme.colors.text.secondary}>{t('common.status.loading')}</Text.S>
        ) : (
          <EmptyState description={t('noWritableGroups')} />
        ))}
      <Controller
        control={control}
        name="folder"
        render={({ field }) => (
          <Input
            label={t('common.labels.folderName')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={errors.folder?.message}
            onSubmitEditing={handleSubmit(onSubmit)}
          />
        )}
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
