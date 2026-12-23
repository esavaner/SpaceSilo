import { nonBlankString } from '@repo/shared/common';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useFileActions } from '@/hooks/useFileActions';
import { FormModal } from './Confirm.modal';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import type { FileFolder, FileListItem } from '@/hooks/useFileList';
import { FolderDestination, GroupDestinationFields, GroupDestinationStatus } from '../GroupDestinationFields';

function useFileNameForm(name: string, requiredMessage: string) {
  return useForm({
    resolver: zodResolver(z.object({ name: nonBlankString(requiredMessage) })),
    defaultValues: { name },
  });
}

export function FileCreateFolderModal({ folder }: { folder?: FileFolder }) {
  const { t } = useTranslation();
  const { create, isPending } = useFileActions();
  const destination = useUploadDestination({ folder, includeAlbums: false });
  const { targetGroup, isGroupsLoading } = destination;
  const {
    control,
    handleSubmit,
    formState: { isSubmitted },
  } = useFileNameForm(t('files.newFolder'), t('files.folderRequired'));
  const submit = formSubmit(
    handleSubmit,
    ({ name }) => {
      if (!targetGroup || isGroupsLoading) return;

      create({ newPath: folder?.path ?? '', name, groupId: targetGroup.id, serverId: targetGroup.serverId });
    },
    isPending
  );

  return (
    <FormModal
      title={t('files.createFolder')}
      message={folder ? undefined : t('files.folderHelp')}
      confirmLabel={t('create')}
      loading={isPending}
      confirmDisabled={!!folder && !targetGroup}
      onConfirm={submit}
    >
      {folder ? <FolderDestination folder={folder} /> : <GroupDestinationFields destination={destination} />}
      <GroupDestinationStatus
        destination={destination}
        submitted={isSubmitted}
        groupRequired={t('groups.noWritable')}
      />
      <FormInput control={control} name="name" label={t('files.folderName')} {...formInputActions(submit)} />
    </FormModal>
  );
}

export function FileRenameModal({ file }: { file: FileListItem }) {
  const { t } = useTranslation();
  const { rename, isPending } = useFileActions();
  const { groups } = useGroupList({ serverId: file.serverId });
  const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
  const canRename = Boolean(group && canEditGroup(group));
  const { handleSubmit, control } = useFileNameForm(file.name, t('files.nameRequired'));
  const submit = formSubmit(
    handleSubmit,
    ({ name }) => {
      if (!canRename) return;
      const lastIndexOf = file.uri.lastIndexOf(file.name);
      const newPath = file.uri.slice(0, lastIndexOf);
      rename({ fileUri: file.uri, newPath, name, groupId: file.groupId, serverId: file.serverId });
    },
    isPending
  );

  return (
    <FormModal
      title={t('files.rename')}
      confirmLabel={t('rename')}
      loading={isPending}
      confirmDisabled={!canRename}
      onConfirm={submit}
    >
      <FormInput control={control} name="name" label={t('files.newName')} {...formInputActions(submit)} />
    </FormModal>
  );
}
