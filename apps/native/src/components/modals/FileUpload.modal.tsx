import {
  Button,
  EmptyState,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { File as ExpoFile } from 'expo-file-system';
import { type ChangeEvent, type DragEvent, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled, { css } from 'styled-components/native';
import { ServerErrors } from '@/components/ServerErrors';
import type { FileUploadSource } from '@/api/core.client';
import { useGroupList, canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { createId, fileSize } from '@/utils/common';

type FileUploadModalProps = {
  currentPath: string;
};

type SelectedFile = {
  id: string;
  source: FileUploadSource;
  name: string;
  size?: number;
};

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const Destination = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const DropZone = styled.Pressable<{ $active: boolean }>`
  width: 100%;
  min-height: 120px;
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[600]};
  border-radius: ${theme.radius[300]};
  border: ${theme.borderWeight[50]} dashed
    ${({ $active }) => ($active ? theme.colors.border.primary.default : theme.colors.border.default)};
  background-color: ${({ $active }) => ($active ? theme.colors.surface.stronger : theme.colors.surface.weak)};
  ${
    Platform.OS === 'web' &&
    css`
      cursor: pointer;
    `
  }
`;

const SelectionList = styled.View`
  gap: ${theme.spacing[200]};
`;

const SelectionItem = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.weak};
`;

const SelectionDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[50]};
`;

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

export const FileUploadModal = ({ currentPath }: FileUploadModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { startUploads } = useFileUpload();
  const colors = useThemeColors();
  const { servers, defaultServer } = useServerContext();
  const { groups, groupErrors, isGroupsLoading } = useGroupList({ includeAllServers: true });
  const writableGroups = [...groups].filter(canEditGroup).sort((left, right) => {
    const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));
    return personalDifference || left.name.localeCompare(right.name);
  });
  const [requestedServerId, setRequestedServerId] = useState(defaultServer?.id ?? servers[0]?.id ?? '');
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selectedServerId = servers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (defaultServer?.id ?? servers[0]?.id ?? '');
  const serverGroups = writableGroups.filter((group) => group.serverId === selectedServerId);
  const targetGroup =
    serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ??
    serverGroups.find((group) => group.personal) ??
    serverGroups[0] ??
    null;

  const addFiles = (selected: FileUploadSource[]) => {
    if (selected.length === 0) return;
    setFiles((current) => [
      ...current,
      ...selected.map((source) => ({
        id: createId(),
        source,
        name: source.name,
        size: source.size,
      })),
    ]);
  };

  const chooseFiles = async () => {
    if (!targetGroup) return;
    if (Platform.OS === 'web') {
      inputRef.current?.click();
      return;
    }

    try {
      const result = await ExpoFile.pickFileAsync({ multipleFiles: true, mimeTypes: '*/*' });
      if (!result.canceled) addFiles(result.result);
    } catch {
      toast.error(t('files.upload.errors.pick'));
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(event.target.files ?? []));
    event.target.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const upload = () => {
    if (!targetGroup || files.length === 0) return;
    startUploads(
      files.map((file) => file.source),
      {
        serverId: targetGroup.serverId,
        groupId: targetGroup.id,
        kind: 'file',
        path: currentPath,
      }
    );
    closeModal();
  };

  const dropZone = (
    <DropZone
      $active={dragActive}
      disabled={!targetGroup || isGroupsLoading}
      accessibilityRole="button"
      accessibilityLabel={t('files.upload.chooseFiles')}
      onPress={() => void chooseFiles()}
    >
      <Icon.FileText size={28} color={colors.text.brand} aria-hidden />
      <Text.L center>
        {t(
          files.length > 0
            ? 'files.upload.addMore'
            : Platform.OS === 'web'
              ? 'files.upload.dropFiles'
              : 'files.upload.chooseFiles'
        )}
      </Text.L>
      <Description center>{t('files.upload.multipleHint')}</Description>
    </DropZone>
  );

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('files.upload.title')}>
      <ModalTitle>{t('files.upload.title')}</ModalTitle>
      <Description>{t('files.upload.description')}</Description>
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
          placeholder={t('files.upload.selectGroup')}
          closeLabel={t('common.actions.close')}
          options={serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: group.personal ? `${group.name} · ${t('common.labels.personal')}` : group.name,
          }))}
          value={targetGroup ? getGroupKey(targetGroup) : ''}
          onValueChange={setRequestedGroupKey}
        />
      ) : isGroupsLoading ? (
        <Description>{t('common.status.loading')}</Description>
      ) : (
        <EmptyState description={t('files.upload.noWritableGroups')} />
      )}

      <Destination>
        <Text.Label>{t('files.upload.destination')}</Text.Label>
        <Text.S>{currentPath || t('files.homeDir')}</Text.S>
      </Destination>

      {Platform.OS === 'web' ? (
        <div
          onDragEnter={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          {dropZone}
        </div>
      ) : (
        dropZone
      )}

      {files.length > 0 ? (
        <SelectionList accessibilityLabel={t('files.upload.selectedFiles')}>
          {files.map((file) => (
            <SelectionItem key={file.id}>
              <Icon.FileText size={18} color={colors.text.default} aria-hidden />
              <SelectionDetails>
                <Text.M numberOfLines={1}>{file.name}</Text.M>
                {typeof file.size === 'number' ? (
                  <Text.Caption color={colors.text.secondary}>{fileSize(file.size)}</Text.Caption>
                ) : null}
              </SelectionDetails>
              <Button
                variant="tertiary"
                size="small"
                accessibilityLabel={t('files.upload.removeFile', { name: file.name })}
                onPress={() => setFiles((current) => current.filter((item) => item.id !== file.id))}
              >
                <Icon.X size={16} color={colors.text.default} aria-hidden />
              </Button>
            </SelectionItem>
          ))}
        </SelectionList>
      ) : null}

      {Platform.OS === 'web' && (
        <input ref={inputRef} type="file" multiple onChange={handleInputChange} style={{ display: 'none' }} />
      )}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={upload} disabled={files.length === 0 || !targetGroup || isGroupsLoading}>
          {t('files.upload.uploadCount', { count: files.length })}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
