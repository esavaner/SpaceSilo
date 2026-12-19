import { nonBlankString } from '@repo/shared/common';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useFileActions } from '@/hooks/useFileActions';
import { EmptyState, InputInfo, Text, theme } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import type { FileFolder } from '@/hooks/useFileList';
import { GroupDestinationFields } from '../GroupDestinationFields';

type FileCreateFolderModalProps = {
  folder?: FileFolder;
};

export const FileCreateFolderModal = ({ folder }: FileCreateFolderModalProps) => {
  const { t } = useTranslation();
  const { create, isPending } = useFileActions();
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
    <FormModal
      title={t('files.createFolder')}
      confirmLabel={t('create')}
      loading={isPending}
      confirmDisabled={!!folder && !targetGroup}
      onConfirm={submit}
    >
      {folder ? (
        <Text.S>
          {folder.label} / {folder.path}
        </Text.S>
      ) : (
        <>
          <Text.S color={theme.colors.text.secondary}>{t('files.folderHelp')}</Text.S>
          <GroupDestinationFields destination={destination} />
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
    </FormModal>
  );
};
