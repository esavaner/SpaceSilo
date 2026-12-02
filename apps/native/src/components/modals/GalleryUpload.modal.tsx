import { canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { Button, Modal, ModalButtons, ModalTitle, Select, Text, theme, useModal } from '@repo/shared/components';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

type GalleryUploadModalProps = {
  groups: GroupListItem[];
  serverLabels: Record<string, string>;
  onSelect: (group: GroupListItem) => void;
};

export const GalleryUploadModal = ({ groups, serverLabels, onSelect }: GalleryUploadModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const writableGroups = [...groups].filter(canEditGroup).sort((left, right) => {
    const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
    return personalDifference || left.name.localeCompare(right.name);
  });
  const [selectedGroupKey, setSelectedGroupKey] = useState(() =>
    writableGroups[0] ? getGroupKey(writableGroups[0]) : ''
  );
  const selectedGroup = writableGroups.find((group) => getGroupKey(group) === selectedGroupKey);

  useEffect(() => {
    if (!writableGroups.some((group) => getGroupKey(group) === selectedGroupKey)) {
      setSelectedGroupKey(writableGroups[0] ? getGroupKey(writableGroups[0]) : '');
    }
  }, [selectedGroupKey, writableGroups]);

  const hasMultipleServers = new Set(writableGroups.map((group) => group.serverId)).size > 1;
  const getGroupLabel = (group: GroupListItem) => {
    const parts = [group.name];
    if (group.personal) parts.push(t('common.labels.personal'));
    if (hasMultipleServers) parts.push(serverLabels[group.serverId] ?? group.serverId);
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

      {writableGroups.length ? (
        <Select
          label={t('common.labels.belongsTo')}
          placeholder={t('gallery.uploadModal.selectGroup')}
          closeLabel={t('common.actions.close')}
          options={writableGroups.map((group) => ({
            value: getGroupKey(group),
            label: getGroupLabel(group),
          }))}
          value={selectedGroupKey}
          onValueChange={setSelectedGroupKey}
        />
      ) : (
        <Description>{t('gallery.uploadModal.noWritableGroups')}</Description>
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
