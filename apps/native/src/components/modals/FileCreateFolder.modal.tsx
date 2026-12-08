import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useFileActions } from '@/hooks/useFileActions';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { useState } from 'react';
import { toast } from '@repo/shared/native/toast';
import { ServerErrors } from '@/components/ServerErrors';

type FileCreateFolderModalProps = {
  currentPath?: string;
};

type CreateFolderForm = {
  folder: string;
};

const getGroupKey = (group: { id: string; serverId: string }) => `${group.serverId}:${group.id}`;

export const FileCreateFolderModal = ({ currentPath = '' }: FileCreateFolderModalProps) => {
  const { t } = useTranslation();
  const { create, isPending } = useFileActions();
  const { closeModal } = useModal();
  const { servers, defaultServer } = useServerContext();
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ includeAllServers: true });
  const writableGroups = [...groups].filter(canEditGroup).sort((left, right) => {
    const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
    return personalDifference || left.name.localeCompare(right.name);
  });
  const [requestedServerId, setRequestedServerId] = useState(defaultServer?.id ?? servers[0]?.id ?? '');
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const selectedServerId = servers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (defaultServer?.id ?? servers[0]?.id ?? '');
  const serverGroups = writableGroups.filter((group) => group.serverId === selectedServerId);
  const targetGroup =
    serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ??
    serverGroups.find((group) => group.personal) ??
    serverGroups[0] ??
    null;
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
      toast.error(t('files.createFolder.noWritableGroups'));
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
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('files.createFolder.title')}>
      <ModalTitle>{t('files.createFolder.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('files.createFolder.description')}</Text.S>
      <ServerErrors errors={groupErrors} />
      {servers.length > 1 ? (
        <Select
          label={t('common.labels.server')}
          closeLabel={t('common.actions.close')}
          options={servers.map((server) => ({ value: server.id, label: server.label }))}
          value={selectedServerId}
          onValueChange={setRequestedServerId}
        />
      ) : null}
      {serverGroups.length > 0 ? (
        <Select
          label={t('common.labels.belongsTo')}
          placeholder={t('files.createFolder.selectGroup')}
          closeLabel={t('common.actions.close')}
          options={serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: group.personal ? `${group.name} · ${t('common.labels.personal')}` : group.name,
          }))}
          value={targetGroup ? getGroupKey(targetGroup) : ''}
          onValueChange={setRequestedGroupKey}
        />
      ) : isGroupsLoading ? (
        <Text.S color={theme.colors.text.secondary}>{t('common.status.loading')}</Text.S>
      ) : (
        <EmptyState description={t('files.createFolder.noWritableGroups')} />
      )}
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
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={handleSubmit(onSubmit)} loading={isPending} disabled={!targetGroup || isGroupsLoading}>
          {t('files.createFolder.submit')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
