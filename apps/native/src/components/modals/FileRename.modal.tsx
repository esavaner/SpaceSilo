import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { FileListItem } from '@/hooks/useFileList';
import { Button, Modal, ModalButtons, ModalTitle, useModal } from '@repo/shared/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { useFilesContext } from '@/providers/FilesProvider';

type FileRenameModalProps = {
  file: FileListItem;
};

type RenameForm = { newName: string };

export const FileRenameModal = ({ file }: FileRenameModalProps) => {
  const { t } = useTranslation();
  const { rename, isPending } = useFileActions();
  const { closeModal } = useModal();
  const { groups } = useFilesContext();
  const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
  const canRename = Boolean(group && canEditGroup(group));
  const schema = yup.object().shape({
    newName: yup.string().required(t('files.nameRequired')).matches(/\S/, t('files.nameRequired')),
  });

  const { handleSubmit, control } = useForm<RenameForm>({
    resolver: yupResolver(schema),
    defaultValues: {
      newName: file.name,
    },
  });

  const submit = formSubmit(
    handleSubmit,
    (values) => {
      if (!canRename) return;
      const lastIndexOf = file.uri.lastIndexOf(file.name);
      const newPath = file.uri.slice(0, lastIndexOf);
      rename({ fileUri: file.uri, newPath, name: values.newName, groupId: file.groupId, serverId: file.serverId });
    },
    isPending
  );

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.rename')}>
      <ModalTitle>{t('files.rename')}</ModalTitle>
      <FormInput control={control} name="newName" label={t('files.newName')} {...formInputActions(submit)} />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} loading={isPending} disabled={!canRename}>
          {t('rename')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
