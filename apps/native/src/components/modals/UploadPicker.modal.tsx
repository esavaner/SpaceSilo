import { Row, SecondaryText } from '../layout';
import {
  Dropzone,
  Icon,
  IconButton,
  InputInfo,
  ListRow,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { FileSelection } from './FileSelection';
import { toast } from '@/lib/toast';
import { File as ExpoFile } from 'expo-file-system';
import { Image } from 'expo-image';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { FileUploadSource } from '@/api/core.client';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { FolderDestination } from '../ShelfDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import type { FileFolder } from '@/hooks/useFileList';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { createId, fileSize } from '@/utils/common';

type UploadPickerModalProps = {
  folder?: FileFolder;
  initialFiles?: File[];
  initialAlbumId?: string;
  initialShelfId?: string;
  initialServerId?: string;
  kind: 'file' | 'gallery';
};

const selectedFile = (source: FileUploadSource) => ({ id: createId(), source, name: source.name, size: source.size });

const Preview = styled.View`
  width: ${theme.spacing[1000]};
  height: ${theme.spacing[1000]};
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.weak};
`;

function UploadPreview({ source }: { source: FileUploadSource }) {
  const colors = useThemeColors();
  const [uri, setUri] = useState(() => {
    if (
      Platform.OS !== 'web' &&
      source instanceof ExpoFile &&
      /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(source.name)
    )
      return source.uri;
  });
  // Only keep object URLs for the visible page of the picker.
  useEffect(() => {
    if (Platform.OS !== 'web' || !(source instanceof Blob) || !source.type.startsWith('image/')) return;
    const url = URL.createObjectURL(source);
    setUri(url);
    return () => URL.revokeObjectURL(url);
  }, [source]);
  return (
    <Preview>
      {uri ? (
        <Image source={{ uri }} contentFit="cover" cachePolicy="memory" style={{ width: '100%', height: '100%' }} />
      ) : (
        <Icon.FileText size={20} color={colors.text.secondary} aria-hidden />
      )}
    </Preview>
  );
}

export const UploadPickerModal = ({
  folder,
  initialFiles = [],
  initialAlbumId,
  initialShelfId,
  initialServerId,
  kind,
}: UploadPickerModalProps) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { startUploads } = useFileUpload();
  const colors = useThemeColors();
  const [files, setFiles] = useState(() => initialFiles.map(selectedFile));
  const hasSelection = files.length > 0;
  const [submitted, setSubmitted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gallery = kind === 'gallery';
  const translationPrefix = gallery ? 'gallery.upload' : 'files.upload';
  const destination = useUploadDestination({
    folder,
    initialAlbumId,
    initialShelfId,
    initialServerId,
    includeAlbums: gallery,
  });

  const addFiles = (selected: FileUploadSource[]) => {
    if (selected.length === 0) return;
    const additions = selected.map(selectedFile);
    setFiles((current) => [...current, ...additions]);
  };

  const chooseFiles = async () => {
    if (!destination.targetShelf) return;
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
      toast.error('uploadPickerFailed', t(gallery ? 'gallery.upload.pickFailed' : 'files.upload.pickFailed'));
    }
  };

  const upload = () => {
    setSubmitted(true);
    const { targetShelf, isShelvesLoading, requestedAlbumId } = destination;
    if (!targetShelf || isShelvesLoading || !hasSelection) return;
    startUploads(
      files.map((file) => file.source),
      {
        kind,
        serverId: targetShelf.serverId,
        shelfId: targetShelf.id,
        ...(gallery ? { albumId: requestedAlbumId || undefined } : { path: folder?.path ?? '' }),
      }
    );
    closeModal();
  };

  return (
    <FormModal
      title={t(`${translationPrefix}.title`)}
      message={folder ? undefined : t(`${translationPrefix}.help`)}
      confirmLabel={hasSelection ? t(`${translationPrefix}.count`, { count: files.length }) : t('upload')}
      confirmDisabled={!!folder && !destination.targetShelf}
      onConfirm={upload}
    >
      <UploadDestinationFields
        destination={destination}
        submitted={submitted}
        shelfRequired={t('shelves.noWritable')}
      />

      {!gallery && <FolderDestination folder={folder} />}

      <Dropzone
        disabled={!destination.targetShelf || destination.isShelvesLoading}
        accessibilityRole="button"
        accessibilityLabel={t(hasSelection ? `${translationPrefix}.more` : 'uploads.choose')}
        onPress={() => void chooseFiles()}
        onFilesDrop={addFiles}
        style={hasSelection ? { minHeight: 52, padding: 12 } : undefined}
      >
        {hasSelection ? (
          <Row>
            <Icon.Plus size={18} color={colors.primary.inverted} aria-hidden />
            <Text.Button color={colors.primary.inverted} style={{ flexShrink: 1 }}>
              {t(`${translationPrefix}.more`)}
            </Text.Button>
          </Row>
        ) : (
          <>
            {gallery ? (
              <Icon.Image size={28} color={colors.primary.default} aria-hidden />
            ) : (
              <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
            )}
            <Text.L center>{t(Platform.OS === 'web' ? `${translationPrefix}.drop` : 'uploads.choose')}</Text.L>
            <SecondaryText center>{t(`${translationPrefix}.hint`)}</SecondaryText>
          </>
        )}
      </Dropzone>
      {submitted && !hasSelection && <InputInfo error>{t('uploads.required')}</InputInfo>}

      <FileSelection files={files} title={t(`${translationPrefix}.selected`)}>
        {(file) => (
          <ListRow
            key={file.id}
            padded={false}
            leading={
              gallery ? (
                <UploadPreview source={file.source} />
              ) : (
                <Icon.FileText size={18} color={colors.text.secondary} aria-hidden />
              )
            }
            title={
              <Text.S weight={600} numberOfLines={2}>
                {file.name}
              </Text.S>
            }
            description={
              typeof file.size === 'number' ? (
                <Text.Caption color={colors.text.secondary}>{fileSize(file.size)}</Text.Caption>
              ) : null
            }
            trailing={
              <IconButton
                icon={Icon.X}
                tone="muted"
                accessibilityLabel={t('removeNamed', { name: file.name })}
                onPress={() => setFiles((current) => current.filter((item) => item !== file))}
              />
            }
          />
        )}
      </FileSelection>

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
    </FormModal>
  );
};
