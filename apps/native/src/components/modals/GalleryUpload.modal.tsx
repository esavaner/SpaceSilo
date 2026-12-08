import { canEditGroup, type GroupListItem, useGroupList } from '@/hooks/useGroupList';
import {
  Button,
  EmptyState,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useServerContext } from '@/providers/ServerProvider';
import { ServerErrors } from '@/components/ServerErrors';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

type GalleryUploadModalProps = {
  onSelect: (group: GroupListItem) => void;
};

export const GalleryUploadModal = ({ onSelect }: GalleryUploadModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { servers, defaultServer } = useServerContext();
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ includeAllServers: true });
  const writableGroups = [...groups].filter(canEditGroup).sort((left, right) => {
    const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
    return personalDifference || left.name.localeCompare(right.name);
  });
  const [requestedServerId, setRequestedServerId] = useState(defaultServer?.id ?? servers[0]?.id ?? '');
  const selectedServerId = servers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (defaultServer?.id ?? servers[0]?.id ?? '');
  const serverGroups = writableGroups.filter((group) => group.serverId === selectedServerId);
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const preferredGroup = serverGroups.find((group) => group.personal) ?? serverGroups[0] ?? null;
  const selectedGroup = serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ?? preferredGroup;

  const getGroupLabel = (group: GroupListItem) => {
    const parts = [group.name];
    if (group.personal) parts.push(t('common.labels.personal'));
    return parts.join(' · ');
  };

  const chooseFiles = () => {
    if (!selectedGroup) return;
    onSelect(selectedGroup);
    closeModal();
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('gallery.uploadModal.title')}>
      <ModalTitle>{t('gallery.uploadModal.title')}</ModalTitle>
      <Description>{t('gallery.uploadModal.description')}</Description>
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

      {serverGroups.length ? (
        <Select
          label={t('common.labels.belongsTo')}
          placeholder={t('gallery.uploadModal.selectGroup')}
          closeLabel={t('common.actions.close')}
          options={serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: getGroupLabel(group),
          }))}
          value={selectedGroup ? getGroupKey(selectedGroup) : ''}
          onValueChange={setRequestedGroupKey}
        />
      ) : isGroupsLoading ? (
        <Description>{t('common.status.loading')}</Description>
      ) : (
        <EmptyState description={t('gallery.uploadModal.noWritableGroups')} />
      )}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={chooseFiles} disabled={!selectedGroup}>
          {t('gallery.uploadModal.chooseFiles')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
