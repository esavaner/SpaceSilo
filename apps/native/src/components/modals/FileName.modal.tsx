import { nonBlankString, type CreateEntryRequest } from '@repo/shared/common';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { fileParentPath } from '@/utils/file-pages';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useModal } from '@repo/shared/native';
import { useServerClient } from '@/hooks/useServerQueries';
import { fileLists, invalidateServerQueries } from '@/utils/list-state';
import { toast } from '@/lib/toast';
import { tApiErr } from '@/i18n/translate';
import { FormModal } from './Confirm.modal';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import type { FileFolder, FileListItem } from '@/hooks/useFileList';
import { FolderDestination, GroupDestinationFields, GroupDestinationStatus } from '../GroupDestinationFields';

function useFileNameForm(name: string, requiredMessage: string) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const client = useQueryClient();
  const getServerClient = useServerClient();
  const { mutate: save, isPending } = useMutation({
    mutationFn: async ({
      serverId,
      fileUri,
      ...request
    }: CreateEntryRequest & { serverId: string; fileUri?: string }) => {
      const files = getServerClient(serverId).files;
      if (fileUri !== undefined) await files.move({ ...request, fileUri });
      else await files.createFolder(request);
    },
    onSuccess: (_, { serverId, fileUri, name }) => {
      closeModal();
      toast.success('fileSaved', fileUri === undefined ? t('files.folderCreated', { name }) : t('files.renamed'));
      void invalidateServerQueries(client, serverId, fileLists);
    },
    onError: (error, { fileUri, name }) => {
      const message = tApiErr(t, error, fileUri === undefined ? 'genericError' : 'files.renameFailed');
      toast.error('fileSaveFailed', message === t('genericError') ? t('files.folderFailed', { name }) : message);
    },
  });
  const form = useForm({
    resolver: zodResolver(z.object({ name: nonBlankString(requiredMessage) })),
    defaultValues: { name },
  });
  return { form, save, isPending };
}

export function FileCreateFolderModal({ folder }: { folder?: FileFolder }) {
  const { t } = useTranslation();
  const destination = useGroupDestination({ folder });
  const { targetGroup, isGroupsLoading } = destination;
  const { form, save, isPending } = useFileNameForm(t('files.newFolder'), t('files.folderRequired'));
  const submit = formSubmit(
    form.handleSubmit,
    ({ name }) => {
      if (!targetGroup || isGroupsLoading) return;

      save({ newPath: folder?.path ?? '', name, groupId: targetGroup.id, serverId: targetGroup.serverId });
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
        submitted={form.formState.isSubmitted}
        groupRequired={t('groups.noWritable')}
      />
      <FormInput control={form.control} name="name" label={t('files.folderName')} {...formInputActions(submit)} />
    </FormModal>
  );
}

export function FileRenameModal({ file }: { file: FileListItem }) {
  const { t } = useTranslation();
  const { findGroup } = useGroupList({ serverId: file.serverId });
  const canRename = canEditGroup(findGroup(file));
  const { form, save, isPending } = useFileNameForm(file.name, t('files.nameRequired'));
  const submit = formSubmit(
    form.handleSubmit,
    ({ name }) => {
      if (!canRename) return;
      save({
        fileUri: file.uri,
        newPath: fileParentPath(file.uri),
        name,
        groupId: file.groupId,
        serverId: file.serverId,
      });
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
      <FormInput control={form.control} name="name" label={t('files.newName')} {...formInputActions(submit)} />
    </FormModal>
  );
}
