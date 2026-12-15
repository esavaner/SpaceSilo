import { CompactStack } from '../layout';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize, formatMediaLocation } from '@/utils/common';
import { getViewerFileKind, type FileInfoResponse, type MediaFileInfoResponse } from '@repo/shared/common';
import { Button, Icon, Text, theme } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { type MediaViewerSource } from './MediaViewer.types';

const Panel = styled.View`
  flex: 1;
  width: 100%;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
`;

const PanelHeader = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
`;

const FileOption = styled(Button)<{ $selected: boolean }>`
  width: 100%;
  justify-content: flex-start;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  border-radius: ${theme.radius[150]};
  border-width: ${theme.borderWeight[25]};
  border-color: ${({ $selected }) => ($selected ? theme.colors.primary.default : theme.colors.neutral.base)};
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.stronger : 'transparent')};
`;

const DetailsScroll = styled.ScrollView`
  flex: 1;
`;

const Details = styled.View`
  gap: ${theme.spacing[300]};
  padding-right: ${theme.spacing[200]};
`;

const Detail = styled.View`
  padding-bottom: ${theme.spacing[300]};
  border-bottom-width: ${theme.borderWeight[25]};
  border-bottom-color: ${theme.colors.surface.darker};
`;

type MediaViewerInfoProps = {
  source: MediaViewerSource;
  onClose: () => void;
};

type DetailRowProps = {
  label: string;
  value: string;
};

const DetailRow = ({ label, value }: DetailRowProps) => (
  <Detail>
    <Text.S color={theme.colors.text.assistive}>{label}</Text.S>
    <Text.L selectable>{value}</Text.L>
  </Detail>
);

const formatExposureTime = (seconds: number) => (seconds < 1 ? `1/${Math.round(1 / seconds)} s` : `${seconds} s`);

export function MediaViewerInfo({ source, onClose }: MediaViewerInfoProps) {
  const { t, i18n } = useTranslation();
  const { allServers } = useServerContext();
  const local = source.kind === 'device-media';
  const server = local ? undefined : allServers.find((item) => item.id === source.serverId);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const fileQuery = useQuery({
    queryKey: [
      'file-info',
      local ? '' : source.serverId,
      source.kind === 'file' ? source.groupId : '',
      source.kind === 'file' ? source.fileUri : '',
      source.kind === 'file' ? source.trashId : undefined,
    ],
    queryFn: () =>
      server!.client.files.info({
        groupId: source.kind === 'file' ? source.groupId : '',
        fileUri: source.kind === 'file' ? source.fileUri : '',
        trashId: source.kind === 'file' ? source.trashId : undefined,
      }),
    enabled: Boolean(server) && source.kind === 'file',
  });
  const mediaQuery = useQuery({
    queryKey: ['media-info', local ? '' : source.serverId, source.kind === 'media' ? source.mediaId : ''],
    queryFn: () => server!.client.photo.info(source.kind === 'media' ? source.mediaId : ''),
    enabled: Boolean(server) && source.kind === 'media',
  });
  const isLoading = local ? false : source.kind === 'file' ? fileQuery.isLoading : mediaQuery.isLoading;
  const isError = local ? false : source.kind === 'file' ? fileQuery.isError : mediaQuery.isError;
  const formatDate = (value: Date | string) => new Date(value).toLocaleString(i18n.language);
  const fileRows = (fileInfo: FileInfoResponse): DetailRowProps[] => {
    const rows = [
      { label: t('name'), value: fileInfo.name },
      ...(!fileInfo.isDirectory && getViewerFileKind(fileInfo.name, fileInfo.mimeType) !== 'fallback'
        ? [
            {
              label: t('type'),
              value: fileInfo.mimeType ?? fileInfo.type?.toUpperCase() ?? t('unknown'),
            },
          ]
        : []),
      { label: t('size'), value: fileSize(fileInfo.size ?? 0) },
      { label: t('files.info.modified'), value: formatDate(fileInfo.modificationTime) },
      { label: t('files.info.created'), value: formatDate(fileInfo.createdAt) },
      { label: t('path'), value: `/${fileInfo.uri}` },
      ...(fileInfo.md5 ? [{ label: t('files.info.checksum'), value: fileInfo.md5 }] : []),
      { label: t('group'), value: fileInfo.group.name },
      { label: t('groupId'), value: fileInfo.group.id },
      {
        label: t('files.info.owner'),
        value: fileInfo.group.owner.name || fileInfo.group.owner.email,
      },
      ...(fileInfo.group.access
        ? [
            {
              label: t('files.info.access'),
              value: t(`files.access.${fileInfo.group.access}`),
            },
          ]
        : []),
      { label: t('server'), value: server?.label ?? '' },
      { label: t('files.info.server'), value: server?.baseUrl ?? '' },
    ];
    return rows;
  };

  const mediaInfo = mediaQuery.data;
  const mediaFiles = mediaInfo?.files ?? [];
  const selectedFile: MediaFileInfoResponse | undefined =
    mediaFiles.find((file) => file.id === selectedFileId) ?? mediaFiles[0];
  const rows: DetailRowProps[] = [];

  if (source.kind === 'file' && fileQuery.data) {
    rows.push(...fileRows(fileQuery.data));
  } else if (source.kind === 'device-media') {
    rows.push(
      { label: t('name'), value: source.name },
      { label: t('type'), value: source.mimeType },
      { label: t('size'), value: fileSize(source.size) },
      { label: t('gallery.info.added'), value: formatDate(source.createdAt) }
    );
    if (source.modifiedAt) {
      rows.push({ label: t('files.info.modified'), value: formatDate(source.modifiedAt) });
    }
  } else if (mediaInfo && selectedFile) {
    rows.push(
      { label: t('group'), value: mediaInfo.groupName },
      { label: t('name'), value: selectedFile.originalName }
    );
    if (
      getViewerFileKind(selectedFile.originalName, selectedFile.mimeType, {
        previewAvailable: selectedFile.displayable,
      }) !== 'fallback'
    ) {
      rows.push({
        label: t('type'),
        value: selectedFile.mimeType ?? (selectedFile.extension.slice(1).toUpperCase() || '-'),
      });
    }
    rows.push(
      { label: t('size'), value: fileSize(selectedFile.size) },
      {
        label: t('gallery.info.preview'),
        value: selectedFile.displayable ? t('yes') : t('no'),
      },
      { label: t('gallery.info.added'), value: formatDate(selectedFile.createdAt) }
    );

    if (selectedFile.width && selectedFile.height) {
      rows.push({
        label: t('gallery.info.dimensions'),
        value: `${selectedFile.width} × ${selectedFile.height}`,
      });
    }
    if (selectedFile.camera) rows.push({ label: t('gallery.info.camera'), value: selectedFile.camera });
    if (selectedFile.lens) rows.push({ label: t('gallery.info.lens'), value: selectedFile.lens });
    if (selectedFile.iso != null) {
      rows.push({ label: t('gallery.info.iso'), value: String(selectedFile.iso) });
    }
    if (selectedFile.aperture != null) {
      rows.push({ label: t('gallery.info.aperture'), value: `f/${selectedFile.aperture}` });
    }
    if (selectedFile.exposureTime != null) {
      rows.push({
        label: t('gallery.info.exposure'),
        value: formatExposureTime(selectedFile.exposureTime),
      });
    }
    if (selectedFile.focalLength != null) {
      rows.push({
        label: t('gallery.info.focalLength'),
        value: `${selectedFile.focalLength} mm`,
      });
    }
    const location = formatMediaLocation(selectedFile.latitude, selectedFile.longitude);
    if (location) rows.push({ label: t('gallery.info.location'), value: location });

    rows.push(
      { label: t('path'), value: selectedFile.path },
      { label: t('gallery.info.checksum'), value: selectedFile.hash }
    );

    if (mediaInfo.capturedAt) {
      rows.push({ label: t('gallery.info.captured'), value: formatDate(mediaInfo.capturedAt) });
    }
    if (mediaInfo.deletedAt) {
      rows.push({ label: t('gallery.info.status'), value: t('gallery.info.inTrash') });
    }
  }

  return (
    <Panel>
      <PanelHeader>
        <Text.H3>{source.kind === 'file' ? t('files.info.title') : t('details')}</Text.H3>
        <Button isIcon variant="tertiary" size="small" onPress={onClose} accessibilityLabel={t('viewer.close')}>
          <Icon.X size={18} aria-hidden />
        </Button>
      </PanelHeader>

      {isLoading && <Text color={theme.colors.text.secondary}>{t('viewer.loading')}</Text>}
      {(isError || (!local && !server)) && <Text color={theme.colors.error.default}>{t('viewer.noDetails')}</Text>}

      {source.kind === 'media' && mediaFiles.length > 1 && (
        <CompactStack>
          <Text.S color={theme.colors.text.secondary}>{t('nav.files')}</Text.S>
          {mediaFiles.map((file) => {
            const selected = file.id === selectedFile?.id;
            return (
              <FileOption
                key={file.id}
                variant={selected ? 'secondary' : 'tertiary'}
                onPress={() => setSelectedFileId(file.id)}
                accessibilityState={{ selected }}
                $selected={selected}
              >
                <Text style={{ flex: 1 }} numberOfLines={1}>
                  {file.originalName}
                </Text>
                {file.isMain ? (
                  <Text.Caption color={theme.colors.text.secondary}>{t('gallery.info.main')}</Text.Caption>
                ) : null}
                <Text.Caption color={theme.colors.text.secondary}>{fileSize(file.size)}</Text.Caption>
              </FileOption>
            );
          })}
        </CompactStack>
      )}

      {rows.length > 0 && (
        <DetailsScroll>
          <Details>
            {rows.map((row) => (
              <DetailRow key={row.label} label={row.label} value={row.value} />
            ))}
          </Details>
        </DetailsScroll>
      )}
    </Panel>
  );
}
