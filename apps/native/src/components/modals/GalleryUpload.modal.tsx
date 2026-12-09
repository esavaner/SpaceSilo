import { useQuery } from '@tanstack/react-query';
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
import { Image } from 'expo-image';
import { type ChangeEvent, type DragEvent, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled, { css } from 'styled-components/native';
import type { FileUploadSource } from '@/api/core.client';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { canEditGroup, type GroupListItem, useGroupList } from '@/hooks/useGroupList';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { useServerContext } from '@/providers/ServerProvider';
import { createId, fileSize } from '@/utils/common';

type GalleryUploadModalProps = {
  initialServerId?: string;
  initialGroupId?: string;
  initialAlbumId?: string;
};

type SelectedFile = {
  id: string;
  source: FileUploadSource;
  name: string;
  size?: number;
  previewUri?: string;
  previewObjectUrl: boolean;
};

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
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

const Preview = styled.View`
  width: ${theme.spacing[1000]};
  height: ${theme.spacing[1000]};
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.medium};
`;

const SelectionDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[50]};
`;

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

const getImagePreview = (source: FileUploadSource) => {
  if (Platform.OS === 'web' && source instanceof Blob && source.type.startsWith('image/')) {
    return { uri: URL.createObjectURL(source), objectUrl: true };
  }
  if (
    Platform.OS !== 'web' &&
    source instanceof ExpoFile &&
    /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(source.name)
  ) {
    return { uri: source.uri, objectUrl: false };
  }
  return { uri: undefined, objectUrl: false };
};

export const GalleryUploadModal = ({ initialServerId, initialGroupId, initialAlbumId }: GalleryUploadModalProps) => {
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
  const [requestedServerId, setRequestedServerId] = useState(
    initialServerId ?? defaultServer?.id ?? servers[0]?.id ?? ''
  );
  const [requestedGroupKey, setRequestedGroupKey] = useState('');
  const [requestedAlbumId, setRequestedAlbumId] = useState(initialAlbumId ?? '');
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const selectedServerId = servers.some((server) => server.id === requestedServerId)
    ? requestedServerId
    : (defaultServer?.id ?? servers[0]?.id ?? '');
  const selectedServer = servers.find((server) => server.id === selectedServerId) ?? null;
  const serverGroups = writableGroups.filter((group) => group.serverId === selectedServerId);
  const initialGroup = serverGroups.find((group) => group.id === initialGroupId);
  const targetGroup =
    serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ??
    initialGroup ??
    serverGroups.find((group) => group.personal) ??
    serverGroups[0] ??
    null;
  const {
    data: albums = [],
    isPending: isAlbumsPending,
    error: albumsError,
  } = useQuery({
    queryKey: ['gallery-upload-albums', selectedServerId, targetGroup?.id],
    queryFn: () => selectedServer!.client.album.findAll({ groupId: targetGroup!.id }),
    enabled: Boolean(selectedServer && targetGroup),
  });

  useEffect(() => {
    if (requestedAlbumId && !isAlbumsPending && !albums.some((album) => album.id === requestedAlbumId)) {
      setRequestedAlbumId('');
    }
  }, [albums, isAlbumsPending, requestedAlbumId]);

  useEffect(
    () => () => {
      filesRef.current
        .filter((file) => file.previewObjectUrl && file.previewUri)
        .forEach((file) => URL.revokeObjectURL(file.previewUri!));
    },
    []
  );

  const addFiles = (selected: FileUploadSource[]) => {
    if (!selected.length) return;
    setFiles((current) => [
      ...current,
      ...selected.map((source) => {
        const preview = getImagePreview(source);
        return {
          id: createId(),
          source,
          name: source.name,
          size: source.size,
          previewUri: preview.uri,
          previewObjectUrl: preview.objectUrl,
        };
      }),
    ]);
  };

  const chooseFiles = async () => {
    if (!targetGroup) return;
    if (Platform.OS === 'web') {
      inputRef.current?.click();
      return;
    }
    try {
      const result = await ExpoFile.pickFileAsync({
        multipleFiles: true,
        mimeTypes: ['image/*', 'video/*'],
      });
      if (!result.canceled) addFiles(result.result);
    } catch {
      toast.error(t('gallery.uploadModal.pickFailed'));
    }
  };

  const removeFile = (file: SelectedFile) => {
    if (file.previewObjectUrl && file.previewUri) URL.revokeObjectURL(file.previewUri);
    setFiles((current) => current.filter((item) => item.id !== file.id));
  };

  const upload = () => {
    if (!targetGroup || files.length === 0) return;
    startUploads(
      files.map((file) => file.source),
      {
        kind: 'gallery',
        serverId: targetGroup.serverId,
        groupId: targetGroup.id,
        ...(requestedAlbumId ? { albumId: requestedAlbumId } : {}),
      }
    );
    closeModal();
  };

  const dropZone = (
    <DropZone
      $active={dragActive}
      disabled={!targetGroup || isGroupsLoading}
      accessibilityRole="button"
      accessibilityLabel={t('gallery.uploadModal.chooseFiles')}
      onPress={() => void chooseFiles()}
    >
      <Icon.Image size={28} color={colors.text.brand} aria-hidden />
      <Text.L center>
        {t(
          files.length > 0
            ? 'gallery.uploadModal.addMore'
            : Platform.OS === 'web'
              ? 'gallery.uploadModal.dropFiles'
              : 'gallery.uploadModal.chooseFiles'
        )}
      </Text.L>
      <Description center>{t('gallery.uploadModal.multipleHint')}</Description>
    </DropZone>
  );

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
          onValueChange={(serverId) => {
            setRequestedServerId(serverId);
            setRequestedGroupKey('');
            setRequestedAlbumId('');
          }}
        />
      ) : null}

      {serverGroups.length ? (
        <Select
          label={t('common.labels.belongsTo')}
          placeholder={t('gallery.uploadModal.selectGroup')}
          closeLabel={t('common.actions.close')}
          options={serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: group.personal ? `${group.name} · ${t('common.labels.personal')}` : group.name,
          }))}
          value={targetGroup ? getGroupKey(targetGroup) : ''}
          onValueChange={(groupKey) => {
            setRequestedGroupKey(groupKey);
            setRequestedAlbumId('');
          }}
        />
      ) : isGroupsLoading ? (
        <Description>{t('common.status.loading')}</Description>
      ) : (
        <EmptyState description={t('gallery.uploadModal.noWritableGroups')} />
      )}

      {targetGroup ? (
        <>
          <Text.Label>{t('gallery.uploadModal.album')}</Text.Label>
          <GalleryAlbumTreePicker
            albums={albums}
            value={requestedAlbumId || null}
            onValueChange={(albumId) => setRequestedAlbumId(albumId ?? '')}
            loading={isAlbumsPending}
            rootOption={{
              label: t('gallery.uploadModal.noAlbum'),
              description: t('gallery.uploadModal.noAlbumDescription'),
            }}
            accessibilityContext={t('gallery.uploadModal.album')}
            maxHeight={220}
          />
          {albumsError ? <Text.S color={colors.text.danger}>{t('gallery.uploadModal.albumLoadFailed')}</Text.S> : null}
        </>
      ) : null}

      {Platform.OS === 'web' ? (
        <div
          onDragEnter={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => setDragActive(false)}
          onDrop={(event: DragEvent<HTMLDivElement>) => {
            event.preventDefault();
            setDragActive(false);
            addFiles(Array.from(event.dataTransfer.files));
          }}
        >
          {dropZone}
        </div>
      ) : (
        dropZone
      )}

      {files.length > 0 ? (
        <SelectionList accessibilityLabel={t('gallery.uploadModal.selectedFiles')}>
          {files.map((file) => (
            <SelectionItem key={file.id}>
              <Preview>
                {file.previewUri ? (
                  <Image
                    source={{ uri: file.previewUri }}
                    contentFit="cover"
                    cachePolicy="memory"
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : (
                  <Icon.FileText size={20} color={colors.text.secondary} aria-hidden />
                )}
              </Preview>
              <SelectionDetails>
                <Text.M numberOfLines={1}>{file.name}</Text.M>
                {typeof file.size === 'number' ? (
                  <Text.Caption color={colors.text.secondary}>{fileSize(file.size)}</Text.Caption>
                ) : null}
              </SelectionDetails>
              <Button
                variant="tertiary"
                size="small"
                accessibilityLabel={t('gallery.uploadModal.removeFile', { name: file.name })}
                onPress={() => removeFile(file)}
              >
                <Icon.X size={16} color={colors.text.default} aria-hidden />
              </Button>
            </SelectionItem>
          ))}
        </SelectionList>
      ) : null}

      {Platform.OS === 'web' ? (
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
          style={{ display: 'none' }}
        />
      ) : null}

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={upload} disabled={!targetGroup || files.length === 0 || isGroupsLoading}>
          {t('gallery.uploadModal.uploadCount', { count: files.length })}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
