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
import { useShelfDestination } from '@/hooks/useShelfDestination';
import { canEditShelf, useShelfList } from '@/hooks/useShelfList';
import type { FileFolder, FileListItem } from '@/hooks/useFileList';
import { FolderDestination, ShelfDestinationFields, ShelfDestinationStatus } from '../ShelfDestinationFields';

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
    onError: (error, { fileUri, name }) =>
      toast.error(
        'fileSaveFailed',
        tApiErr(t, error, fileUri === undefined ? 'files.folderFailed' : 'files.renameFailed', { name })
      ),
  });
  const form = useForm({
    resolver: zodResolver(z.object({ name: nonBlankString(requiredMessage) })),
    defaultValues: { name },
  });
  return { form, save, isPending };
}

export function FileCreateFolderModal({ folder }: { folder?: FileFolder }) {
  const { t } = useTranslation();
  const destination = useShelfDestination({ folder });
  const { targetShelf, isShelvesLoading } = destination;
  const { form, save, isPending } = useFileNameForm(t('files.newFolder'), t('files.folderRequired'));
  const submit = formSubmit(
    form.handleSubmit,
    ({ name }) => {
      if (!targetShelf || isShelvesLoading) return;

      save({ newPath: folder?.path ?? '', name, shelfId: targetShelf.id, serverId: targetShelf.serverId });
    },
    isPending
  );

  return (
    <FormModal
      title={t('files.createFolder')}
      message={folder ? undefined : t('files.folderHelp')}
      confirmLabel={t('create')}
      loading={isPending}
      confirmDisabled={!!folder && !targetShelf}
      onConfirm={submit}
    >
      {folder ? (
        <FolderDestination folder={folder} />
      ) : (
        <ShelfDestinationFields destination={destination} disabled={isPending} />
      )}
      <ShelfDestinationStatus
        destination={destination}
        submitted={form.formState.isSubmitted}
        shelfRequired={t('shelves.noWritable')}
      />
      <FormInput
        disabled={isPending}
        control={form.control}
        name="name"
        required
        label={t('files.folderName')}
        {...formInputActions(submit)}
      />
    </FormModal>
  );
}

export function FileRenameModal({ file }: { file: FileListItem }) {
  const { t } = useTranslation();
  const { findShelf } = useShelfList({ serverId: file.serverId });
  const canRename = canEditShelf(findShelf(file));
  const { form, save, isPending } = useFileNameForm(file.name, t('files.nameRequired'));
  const submit = formSubmit(
    form.handleSubmit,
    ({ name }) => {
      if (!canRename) return;
      save({
        fileUri: file.uri,
        newPath: fileParentPath(file.uri),
        name,
        shelfId: file.shelfId,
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
      <FormInput
        disabled={isPending}
        control={form.control}
        name="name"
        required
        label={t('files.newName')}
        {...formInputActions(submit)}
      />
    </FormModal>
  );
}
