import { CompactStack, ItemDetails, SecondaryText } from '../layout';
import {
  Button,
  Dropzone,
  Icon,
  InputInfo,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { File as ExpoFile } from 'expo-file-system';
import { Image } from 'expo-image';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { FileUploadSource } from '@/api/core.client';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import type { FileFolder } from '@/hooks/useFileList';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { createId, fileSize } from '@/utils/common';

type UploadPickerModalProps = {
  folder?: FileFolder;
  initialFiles?: File[];
  initialAlbumId?: string;
  initialGroupId?: string;
  initialServerId?: string;
  kind: 'file' | 'gallery';
};

type SelectedFile = {
  id: string;
  source: FileUploadSource;
  name: string;
  size?: number;
  previewUri?: string;
  previewObjectUrl: boolean;
};

const Destination = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const SelectionItem = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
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

function selectedFile(source: FileUploadSource, gallery: boolean): SelectedFile {
  const preview = gallery ? getImagePreview(source) : { uri: undefined, objectUrl: false };
  return {
    id: createId(),
    source,
    name: source.name,
    size: source.size,
    previewUri: preview.uri,
    previewObjectUrl: preview.objectUrl,
  };
}

export const UploadPickerModal = ({
  folder,
  initialFiles = [],
  initialAlbumId,
  initialGroupId,
  initialServerId,
  kind,
}: UploadPickerModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { startUploads } = useFileUpload();
  const colors = useThemeColors();
  const [files, setFiles] = useState(() => initialFiles.map((file) => selectedFile(file, false)));
  const [submitted, setSubmitted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const gallery = kind === 'gallery';
  const translationPrefix = gallery ? 'gallery.upload' : 'files.upload';
  const destination = useUploadDestination({
    folder,
    initialAlbumId,
    initialGroupId,
    initialServerId,
    includeAlbums: gallery,
  });

  useEffect(
    () => () => {
      filesRef.current
        .filter((file) => file.previewObjectUrl && file.previewUri)
        .forEach((file) => URL.revokeObjectURL(file.previewUri!));
    },
    []
  );

  const addFiles = (selected: FileUploadSource[]) => {
    if (selected.length === 0) return;
    const additions = selected.map((file) => selectedFile(file, gallery));
    setFiles((current) => [...current, ...additions]);
  };

  const chooseFiles = async () => {
    if (!destination.targetGroup) return;
    if (Platform.OS === 'web') {
      inputRef.current?.click();
      return;
    }
    try {
      const result = await ExpoFile.pickFileAsync({
        multipleFiles: true,
        mimeTypes: gallery ? ['image/*', 'video/*'] : '*/*',
      });
      if (!result.canceled) addFiles(result.result);
    } catch {
      toast.error(t(gallery ? 'gallery.upload.pickFailed' : 'files.upload.pickFailed'));
    }
  };

  const removeFile = (file: SelectedFile) => {
    if (file.previewObjectUrl && file.previewUri) URL.revokeObjectURL(file.previewUri);
    setFiles((current) => current.filter((item) => item.id !== file.id));
  };

  const upload = () => {
    setSubmitted(true);
    if (!destination.targetGroup || destination.isGroupsLoading || files.length === 0) return;
    startUploads(
      files.map((file) => file.source),
      gallery
        ? {
            kind: 'gallery',
            serverId: destination.targetGroup.serverId,
            groupId: destination.targetGroup.id,
            ...(destination.requestedAlbumId ? { albumId: destination.requestedAlbumId } : {}),
          }
        : {
            kind: 'file',
            serverId: destination.targetGroup.serverId,
            groupId: destination.targetGroup.id,
            path: folder?.path ?? '',
          }
    );
    closeModal();
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t(`${translationPrefix}.title`)}>
      <ModalTitle>{t(`${translationPrefix}.title`)}</ModalTitle>
      {!folder && <SecondaryText>{t(`${translationPrefix}.help`)}</SecondaryText>}
      <UploadDestinationFields
        showGroupSelect={!folder}
        destination={destination}
        submitted={submitted}
        groupRequired={t('groups.noWritable')}
        groupPlaceholder={t('groups.select')}
        includeAlbums={gallery}
        albumLabel={gallery ? t('album') : undefined}
        noAlbum={gallery ? t('albums.noneSelected') : undefined}
        noAlbumDescription={gallery ? t('gallery.upload.noAlbum') : undefined}
        albumLoadFailed={gallery ? t('gallery.upload.loadFailed') : undefined}
      />

      {!gallery ? (
        <Destination>
          <Text.Label>{t('files.upload.destination')}</Text.Label>
          <Text.S>{folder ? `${folder.label} / ${folder.path}` : t('home')}</Text.S>
        </Destination>
      ) : null}

      <Dropzone
        disabled={!destination.targetGroup || destination.isGroupsLoading}
        accessibilityRole="button"
        accessibilityLabel={t('uploads.choose')}
        onPress={() => void chooseFiles()}
        onFilesDrop={addFiles}
      >
        {gallery ? (
          <Icon.Image size={28} color={colors.primary.default} aria-hidden />
        ) : (
          <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
        )}
        <Text.L center>
          {t(
            files.length > 0
              ? `${translationPrefix}.more`
              : Platform.OS === 'web'
                ? `${translationPrefix}.drop`
                : 'uploads.choose'
          )}
        </Text.L>
        <SecondaryText center>{t(`${translationPrefix}.hint`)}</SecondaryText>
      </Dropzone>
      {submitted && files.length === 0 && <InputInfo error>{t('uploads.required')}</InputInfo>}

      {files.length > 0 ? (
        <CompactStack accessibilityLabel={t(`${translationPrefix}.selected`)}>
          {files.map((file) => (
            <SelectionItem key={file.id}>
              {gallery ? (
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
              ) : (
                <Icon.FileText size={18} aria-hidden />
              )}
              <ItemDetails>
                <Text.M numberOfLines={1}>{file.name}</Text.M>
                {typeof file.size === 'number' ? (
                  <Text.Caption color={colors.text.secondary}>{fileSize(file.size)}</Text.Caption>
                ) : null}
              </ItemDetails>
              <Button
                isIcon
                variant="tertiary"
                size="small"
                accessibilityLabel={t('uploads.remove', { name: file.name })}
                onPress={() => removeFile(file)}
              >
                <Icon.X size={16} aria-hidden />
              </Button>
            </SelectionItem>
          ))}
        </CompactStack>
      ) : null}

      {Platform.OS === 'web' ? (
        <input
          ref={inputRef}
          type="file"
          accept={gallery ? 'image/*,video/*' : undefined}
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
          {t('cancel')}
        </Button>
        <Button onPress={upload} disabled={!!folder && !destination.targetGroup}>
          {t(`${translationPrefix}.count`, { count: files.length })}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
