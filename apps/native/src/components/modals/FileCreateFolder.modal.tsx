import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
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
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields } from '../GroupDestinationFields';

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
    folder: yup.string().required(t('files.folderRequired')).matches(/\S/, t('files.folderRequired')),
  });

  const {
    handleSubmit,
    control,
    formState: { isSubmitted },
  } = useForm<CreateFolderForm>({
    resolver: yupResolver(schema),
    defaultValues: {
      folder: t('files.newFolder'),
    },
  });

  const submit = formSubmit(
    handleSubmit,
    (values) => {
      if (!targetGroup || isGroupsLoading) return;

      create({
        newPath: currentPath,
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
      <Text.S color={theme.colors.text.secondary}>{t('files.folderHelp')}</Text.S>
      <GroupDestinationFields destination={destination} groupPlaceholder={t('groups.select')} />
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
        <Button onPress={submit} loading={isPending}>
          {t('create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
