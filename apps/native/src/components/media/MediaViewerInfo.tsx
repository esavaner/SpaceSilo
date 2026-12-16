import { CompactStack, ItemDetails, Row, SectionHeader } from '../layout';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize, formatMediaLocation } from '@/utils/common';
import { DEFAULT_MIME_TYPE, getViewerFileKind, type ViewerFileKind } from '@repo/shared/common';
import { Button, Icon, type LucideIcon, Text, theme, useThemeColors } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { type MediaViewerSource } from './MediaViewer.types';

const Panel = styled.View`
  flex: 1;
  width: 100%;
`;

const Header = styled(SectionHeader)`
  padding: ${theme.spacing[300]} ${theme.spacing[400]};
  border-bottom-width: ${theme.borderWeight[25]};
  border-bottom-color: ${theme.colors.surface.stronger};
`;

const Details = styled.View`
  padding: ${theme.spacing[400]};
  gap: ${theme.spacing[300]};
`;

const Summary = styled(Row)`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[200]} 0 ${theme.spacing[300]};
`;

const FileIcon = styled.View`
  background-color: ${theme.colors.surface.brandPrimary};
  border-radius: ${theme.radius[300]};
  padding: ${theme.spacing[300]};
`;

const Card = styled.View`
  background-color: ${theme.colors.surface.weak};
  border-radius: ${theme.radius[300]};
  padding: ${theme.spacing[400]};
  gap: ${theme.spacing[300]};
`;

const Field = styled.View`
  gap: ${theme.spacing[50]};
`;

const Label = styled(Text.S)`
  color: ${theme.colors.text.secondary};
  max-width: 42%;
`;

const Value = styled(Text)`
  flex: 1;
  text-align: right;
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

type MediaViewerInfoProps = {
  source: MediaViewerSource;
  onClose: () => void;
};

const mediaIcons: Partial<Record<ViewerFileKind, LucideIcon>> = {
  image: Icon.Image,
  video: Icon.Play,
  audio: Icon.Music,
};

type FileSummaryProps = {
  name: string;
  size?: number;
  mimeType?: string;
  extension?: string;
  isDirectory?: boolean;
  displayable?: boolean;
};

function FileSummary({ name, size, mimeType, extension, isDirectory, displayable }: FileSummaryProps) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const kind = getViewerFileKind(name, mimeType, { previewAvailable: displayable });
  const TypeIcon = isDirectory ? Icon.Folder : (mediaIcons[kind] ?? Icon.FileText);
  const fileType = mimeType && mimeType !== DEFAULT_MIME_TYPE ? mimeType : extension?.toUpperCase();
  const type = isDirectory ? t('folder') : fileType || t('file');
  const metadata = [type, size != null && fileSize(size)].filter(Boolean).join(' · ');

  return (
    <Summary>
      <FileIcon>
        <TypeIcon size={24} color={colors.text.light} aria-hidden />
      </FileIcon>
      <ItemDetails>
        <Text.L weight={700} selectable>
          {name}
        </Text.L>
        <Text.S selectable color={theme.colors.text.secondary}>
          {metadata}
        </Text.S>
      </ItemDetails>
    </Summary>
  );
}

type DetailSectionProps = {
  title: string;
  icon: LucideIcon;
  rows: [label: string, value: string | null | undefined, layout?: 'stacked' | 'code'][];
};

function DetailSection({ title, icon: SectionIcon, rows }: DetailSectionProps) {
  const colors = useThemeColors();
  const fields = rows.filter(([, value]) => value);
  if (!fields.length) return null;

  return (
    <Card>
      <Row>
        <SectionIcon size={18} color={colors.primary.inverted} aria-hidden />
        <Text weight={700} accessibilityRole="header">
          {title}
        </Text>
      </Row>
      {fields.map(([label, value, layout]) =>
        layout ? (
          <Field key={label}>
            <Text.S color={theme.colors.text.secondary}>{label}</Text.S>
            {layout === 'code' ? (
              <Text.S selectable style={{ fontFamily: 'monospace' }}>
                {value}
              </Text.S>
            ) : (
              <Text selectable>{value}</Text>
            )}
          </Field>
        ) : (
          <Row key={label}>
            <Label>{label}</Label>
            <Value selectable>{value}</Value>
          </Row>
        )
      )}
    </Card>
  );
}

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
  const formatDate = (value: Date | string) =>
    new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'medium' });

  const file = fileQuery.data;
  const media = mediaQuery.data;
  const mediaFiles = media?.files ?? [];
  const selectedFile = mediaFiles.find((item) => item.id === selectedFileId) ?? mediaFiles[0];
  let details;

  if (source.kind === 'file' && file) {
    const { group } = file;
    details = (
      <>
        <FileSummary
          name={file.name}
          mimeType={file.mimeType}
          extension={file.type}
          size={file.size}
          isDirectory={file.isDirectory}
        />
        <DetailSection
          title={t('files.info.dates')}
          icon={Icon.CalendarDays}
          rows={[
            [t('files.info.created'), formatDate(file.createdAt)],
            [t('files.info.modified'), formatDate(file.modificationTime)],
          ]}
        />
        <DetailSection
          title={t('files.info.storage')}
          icon={Icon.Folder}
          rows={[
            [t('path'), `/${file.uri}`, 'stacked'],
            [t('server'), server?.label],
            [t('files.info.server'), server?.baseUrl],
          ]}
        />
        <DetailSection
          title={t('files.info.groupAccess')}
          icon={Icon.Users}
          rows={[
            [t('group'), group.name],
            [t('files.info.owner'), group.owner.name || group.owner.email],
            [t('files.info.access'), group.access && t(`files.access.${group.access}`)],
          ]}
        />
        <DetailSection
          title={t('files.info.identifiers')}
          icon={Icon.Fingerprint}
          rows={[
            [t('groupId'), group.id, 'code'],
            [t('files.info.checksum'), file.md5, 'code'],
          ]}
        />
      </>
    );
  } else if (source.kind === 'device-media') {
    details = (
      <>
        <FileSummary name={source.name} mimeType={source.mimeType} size={source.size} />
        <DetailSection
          title={t('files.info.dates')}
          icon={Icon.CalendarDays}
          rows={[
            [t('gallery.info.added'), formatDate(source.createdAt)],
            [t('files.info.modified'), source.modifiedAt && formatDate(source.modifiedAt)],
          ]}
        />
      </>
    );
  } else if (media && selectedFile) {
    const { width, height, aperture, exposureTime, focalLength, latitude, longitude } = selectedFile;
    details = (
      <>
        <FileSummary
          name={selectedFile.originalName}
          mimeType={selectedFile.mimeType}
          extension={selectedFile.extension.slice(1)}
          size={selectedFile.size}
          displayable={selectedFile.displayable}
        />
        <DetailSection
          title={t('gallery.info.properties')}
          icon={Icon.Info}
          rows={[
            [t('gallery.info.status'), media.deletedAt && t('gallery.info.inTrash')],
            [t('gallery.info.dimensions'), width && height ? `${width} × ${height}` : null],
            [t('gallery.info.preview'), selectedFile.displayable ? t('yes') : t('no')],
            [t('gallery.info.location'), formatMediaLocation(latitude, longitude)],
          ]}
        />
        <DetailSection
          title={t('files.info.dates')}
          icon={Icon.CalendarDays}
          rows={[
            [t('gallery.info.captured'), media.capturedAt && formatDate(media.capturedAt)],
            [t('gallery.info.added'), formatDate(selectedFile.createdAt)],
          ]}
        />
        <DetailSection
          title={t('gallery.info.cameraSettings')}
          icon={Icon.Camera}
          rows={[
            [t('gallery.info.camera'), selectedFile.camera],
            [t('gallery.info.lens'), selectedFile.lens],
            [t('gallery.info.iso'), selectedFile.iso?.toString()],
            [t('gallery.info.aperture'), aperture != null ? `f/${aperture}` : null],
            [t('gallery.info.exposure'), exposureTime != null ? formatExposureTime(exposureTime) : null],
            [t('gallery.info.focalLength'), focalLength != null ? `${focalLength} mm` : null],
          ]}
        />
        <DetailSection
          title={t('files.info.storage')}
          icon={Icon.Folder}
          rows={[
            [t('group'), media.groupName],
            [t('path'), selectedFile.path, 'stacked'],
            [t('gallery.info.checksum'), selectedFile.hash, 'code'],
          ]}
        />
      </>
    );
  }

  return (
    <Panel>
      <Header>
        <Text.H3>{source.kind === 'file' ? t('files.info.title') : t('details')}</Text.H3>
        <Button
          isIcon
          variant="tertiary"
          size="small"
          hitSlop={8}
          onPress={onClose}
          accessibilityLabel={t('viewer.close')}
        >
          <Icon.X size={18} aria-hidden />
        </Button>
      </Header>
      <ScrollView>
        <Details>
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
          {details}
        </Details>
      </ScrollView>
    </Panel>
  );
}
