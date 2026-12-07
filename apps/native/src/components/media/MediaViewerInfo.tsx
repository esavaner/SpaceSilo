import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { getViewerFileKind, type FileInfoResponse, type MediaFileInfoResponse } from '@repo/shared/common';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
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
  background-color: ${theme.colors.surface.default};
`;

const PanelHeader = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
`;

const Files = styled.View`
  gap: ${theme.spacing[200]};
`;

const FileOption = styled(Button)<{ $selected: boolean }>`
  width: 100%;
  justify-content: flex-start;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  border-radius: ${theme.radius[150]};
  border-width: ${theme.borderWeight[25]};
  border-color: ${({ $selected }) => ($selected ? theme.colors.border.primary.default : theme.colors.border.default)};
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
  gap: ${theme.spacing[100]};
  padding-bottom: ${theme.spacing[300]};
  border-bottom-width: ${theme.borderWeight[25]};
  border-bottom-color: ${theme.colors.border.default};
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
    <Text.S color={theme.colors.text.secondary}>{label}</Text.S>
    <Text selectable>{value}</Text>
  </Detail>
);

const formatExposureTime = (seconds: number) => (seconds < 1 ? `1/${Math.round(1 / seconds)} s` : `${seconds} s`);

export function MediaViewerInfo({ source, onClose }: MediaViewerInfoProps) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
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
    ],
    queryFn: () =>
      server!.client.files.info({
        groupId: source.kind === 'file' ? source.groupId : '',
        fileUri: source.kind === 'file' ? source.fileUri : '',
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
      { label: t('files.infoModal.labels.name'), value: fileInfo.name },
      ...(!fileInfo.isDirectory && getViewerFileKind(fileInfo.name, fileInfo.mimeType) !== 'fallback'
        ? [
            {
              label: t('files.infoModal.labels.type'),
              value: fileInfo.mimeType ?? fileInfo.type?.toUpperCase() ?? t('files.infoModal.unknown'),
            },
          ]
        : []),
      { label: t('files.infoModal.labels.size'), value: fileSize(fileInfo.size ?? 0) },
      { label: t('files.infoModal.labels.modified'), value: formatDate(fileInfo.modificationTime) },
      { label: t('files.infoModal.labels.created'), value: formatDate(fileInfo.createdAt) },
      { label: t('files.infoModal.labels.path'), value: `/${fileInfo.uri}` },
      ...(fileInfo.md5 ? [{ label: t('files.infoModal.labels.checksum'), value: fileInfo.md5 }] : []),
      { label: t('files.infoModal.labels.group'), value: fileInfo.group.name },
      { label: t('files.infoModal.labels.groupId'), value: fileInfo.group.id },
      {
        label: t('files.infoModal.labels.groupOwner'),
        value: fileInfo.group.owner.name || fileInfo.group.owner.email,
      },
      ...(fileInfo.group.access
        ? [
            {
              label: t('files.infoModal.labels.groupAccess'),
              value: t(`files.infoModal.access.${fileInfo.group.access}`),
            },
          ]
        : []),
      { label: t('files.infoModal.labels.server'), value: server?.label ?? '' },
      { label: t('files.infoModal.labels.serverAddress'), value: server?.baseUrl ?? '' },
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
      { label: t('gallery.info.labels.name'), value: source.name },
      { label: t('gallery.info.labels.type'), value: source.mimeType },
      { label: t('gallery.info.labels.size'), value: fileSize(source.size) },
      { label: t('gallery.info.labels.added'), value: formatDate(source.createdAt) }
    );
    if (source.modifiedAt) {
      rows.push({ label: t('files.infoModal.labels.modified'), value: formatDate(source.modifiedAt) });
    }
  } else if (mediaInfo && selectedFile) {
    rows.push(
      { label: t('gallery.info.labels.group'), value: mediaInfo.groupName },
      { label: t('gallery.info.labels.name'), value: selectedFile.originalName }
    );
    if (
      getViewerFileKind(selectedFile.originalName, selectedFile.mimeType, {
        previewAvailable: selectedFile.displayable,
      }) !== 'fallback'
    ) {
      rows.push({
        label: t('gallery.info.labels.type'),
        value: selectedFile.mimeType ?? (selectedFile.extension.slice(1).toUpperCase() || '-'),
      });
    }
    rows.push(
      { label: t('gallery.info.labels.size'), value: fileSize(selectedFile.size) },
      {
        label: t('gallery.info.labels.preview'),
        value: selectedFile.displayable ? t('gallery.info.yes') : t('gallery.info.no'),
      },
      { label: t('gallery.info.labels.added'), value: formatDate(selectedFile.createdAt) }
    );

    if (selectedFile.width && selectedFile.height) {
      rows.push({
        label: t('gallery.info.labels.dimensions'),
        value: `${selectedFile.width} × ${selectedFile.height}`,
      });
    }
    if (selectedFile.camera) rows.push({ label: t('gallery.info.labels.camera'), value: selectedFile.camera });
    if (selectedFile.lens) rows.push({ label: t('gallery.info.labels.lens'), value: selectedFile.lens });
    if (selectedFile.iso !== undefined) {
      rows.push({ label: t('gallery.info.labels.iso'), value: String(selectedFile.iso) });
    }
    if (selectedFile.aperture !== undefined) {
      rows.push({ label: t('gallery.info.labels.aperture'), value: `f/${selectedFile.aperture}` });
    }
    if (selectedFile.exposureTime !== undefined) {
      rows.push({
        label: t('gallery.info.labels.exposureTime'),
        value: formatExposureTime(selectedFile.exposureTime),
      });
    }
    if (selectedFile.focalLength !== undefined) {
      rows.push({
        label: t('gallery.info.labels.focalLength'),
        value: `${selectedFile.focalLength} mm`,
      });
    }
    if (selectedFile.latitude !== undefined && selectedFile.longitude !== undefined) {
      rows.push({
        label: t('gallery.info.labels.location'),
        value: `${selectedFile.latitude.toFixed(5)}, ${selectedFile.longitude.toFixed(5)}`,
      });
    }

    rows.push(
      { label: t('gallery.info.labels.path'), value: selectedFile.path },
      { label: t('gallery.info.labels.checksum'), value: selectedFile.hash }
    );

    if (mediaInfo.capturedAt) {
      rows.push({ label: t('gallery.info.labels.captured'), value: formatDate(mediaInfo.capturedAt) });
    }
    if (mediaInfo.deletedAt) {
      rows.push({ label: t('gallery.info.labels.status'), value: t('gallery.info.inTrash') });
    }
  }

  return (
    <Panel>
      <PanelHeader>
        <Text.H3>{source.kind === 'file' ? t('files.infoModal.title') : t('gallery.info.title')}</Text.H3>
        <Button variant="tertiary" size="small" onPress={onClose} accessibilityLabel={t('viewer.close')}>
          <Icon.X size={18} color={colors.text.default} aria-hidden />
        </Button>
      </PanelHeader>

      {isLoading && <Text color={theme.colors.text.secondary}>{t('viewer.loadingDetails')}</Text>}
      {(isError || (!local && !server)) && (
        <Text color={theme.colors.text.danger}>{t('viewer.detailsUnavailable')}</Text>
      )}

      {source.kind === 'media' && mediaFiles.length > 1 && (
        <Files>
          <Text.S color={theme.colors.text.secondary}>{t('gallery.info.files')}</Text.S>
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
        </Files>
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
