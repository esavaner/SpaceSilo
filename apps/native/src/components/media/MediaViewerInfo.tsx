import { ItemDetails, Row, SectionHeader } from '../layout';
import { CaptureDateEditor, type CaptureDateChange } from '../gallery/CaptureDateEditor';
import { invalidateGalleryQueries } from '@/utils/gallery-actions';
import { tApiErr } from '@/i18n/translate';
import { toast } from '@/lib/toast';
import { archiveDownload, fileDownload, type ViewerFile } from '../../hooks/useDownload';
import { ViewerFileActions } from './ViewerFileActions';
import { useServerContext } from '@/providers/ServerProvider';
import { resolveDeviceMediaItemVersionDetails } from '@/lib/device-media-library';
import { fileSize, formatMediaLocation } from '@/utils/common';
import {
  DEFAULT_MIME_TYPE,
  getViewerFileKind,
  type MediaFileInfoResponse,
  type ViewerFileKind,
} from '@repo/shared/common';
import { Button, Icon, type LucideIcon, Select, Tabs, Text, theme, useThemeColors } from '@repo/shared/native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode, useState } from 'react';
import { Platform, ScrollView } from 'react-native';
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

const FileFooter = styled.View`
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.surface.stronger};
  padding-top: ${theme.spacing[200]};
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

function FileSwitcher({
  files,
  value,
  onValueChange,
}: {
  files: MediaFileInfoResponse[];
  value: string;
  onValueChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  const items = files.map((file) => {
    const role = file.isMain ? t('gallery.info.main') : t('gallery.info.sidecar');
    const extension = file.extension.slice(1).toUpperCase();
    const label =
      files.length === 2 ? [role, extension].filter(Boolean).join(' · ') : file.isMain ? role : extension || role;
    return { value: file.id, label, accessibilityLabel: `${role} · ${file.originalName}` };
  });

  if (items.length > 3 || new Set(items.map((item) => item.label)).size !== items.length) {
    return (
      <Select
        label={t('nav.files')}
        closeLabel={t('close')}
        options={items.map(({ value, accessibilityLabel }) => ({ value, label: accessibilityLabel }))}
        value={value}
        onValueChange={onValueChange}
      />
    );
  }
  return <Tabs accessibilityLabel={t('nav.files')} items={items} value={value} onValueChange={onValueChange} />;
}

type MediaViewerInfoProps = {
  source: MediaViewerSource;
  onClose: () => void;
  currentFile?: ViewerFile;
  imageSettings?: ReactNode;
  onSelectComponent?: (fileId?: string) => void;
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
  action?: ReactNode;
  children?: ReactNode;
  rows: [label: string, value: string | null | undefined, layout?: 'stacked' | 'code'][];
};

function DetailSection({ title, icon: SectionIcon, rows, action, children }: DetailSectionProps) {
  const colors = useThemeColors();
  const fields = rows.filter(([, value]) => value);
  if (!fields.length) return null;

  return (
    <Card>
      <Row>
        <SectionIcon size={18} color={colors.primary.inverted} aria-hidden />
        <Text style={{ flex: 1 }} weight={700} accessibilityRole="header">
          {title}
        </Text>
        {action}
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
      {children}
    </Card>
  );
}

const formatExposureTime = (seconds: number) => (seconds < 1 ? `1/${Math.round(1 / seconds)} s` : `${seconds} s`);

export function MediaViewerInfo({
  source,
  onClose,
  currentFile,
  imageSettings,
  onSelectComponent,
}: MediaViewerInfoProps) {
  const { t, i18n } = useTranslation();
  const { servers } = useServerContext();
  const local = source.kind === 'device-media';
  const server = local
    ? undefined
    : servers.find(
        (item) =>
          item.id === source.serverId &&
          (source.kind !== 'media' || !source.gallery || item.client.account?.id === source.gallery.accountId)
      );
  const [selectedFileId, setSelectedFileId] = useState(source.kind === 'media' ? source.fileId : undefined);
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();
  const phone = local ? source.deviceItem : undefined;
  const personalStatus = source.kind === 'media' && server ? source.gallery?.personalStatus : undefined;
  const details = useQuery({
    queryKey: ['phone-details', phone?.id, phone?.modificationTime, phone?.uri],
    queryFn: () => resolveDeviceMediaItemVersionDetails(phone!),
    enabled: Boolean(phone && phone.size === null),
    networkMode: 'always',
  });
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
  const mediaQueryKey = [
    'media-info',
    local ? '' : source.serverId,
    server?.client.account?.id,
    source.kind === 'media' ? source.mediaId : '',
  ];
  const mediaQuery = useQuery({
    queryKey: mediaQueryKey,
    queryFn: ({ signal }) => server!.client.photo.info(source.kind === 'media' ? source.mediaId : '', signal),
    enabled: Boolean(server) && source.kind === 'media',
  });
  const isLoading = local ? false : source.kind === 'file' ? fileQuery.isLoading : mediaQuery.isLoading;
  const isError = local ? false : source.kind === 'file' ? fileQuery.isError : mediaQuery.isError;
  const formatDate = (value?: Date | string | null) =>
    value ? new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'medium' }) : null;

  const file = source.kind === 'file' ? fileQuery.data : undefined;
  const media = source.kind === 'media' ? mediaQuery.data : undefined;
  const mediaFiles = media?.files ?? [];
  const selectedFile = mediaFiles.find((item) => item.id === selectedFileId) ?? mediaFiles[0];
  const hasSidecars = mediaFiles.length > 1;
  let download: ViewerFile | undefined;
  if (local) {
    download = currentFile;
  } else if (server && source.kind === 'file' && file) {
    const { groupId, fileUri, trashId } = source;
    if (!file.isDirectory) {
      download = fileDownload(server.client, { groupId, fileUri, trashId }, file);
    } else if (!trashId) {
      download = archiveDownload(server.client, { groupId, source: 'files', items: [fileUri] }, file.name);
    }
  } else if (server && media && selectedFile?.available) {
    download = {
      name: selectedFile.originalName,
      mimeType: selectedFile.mimeType ?? DEFAULT_MIME_TYPE,
      download: () => server.client.photo.download(media.id, selectedFile.id),
    };
  }
  const item = local ? source : (file ?? selectedFile);
  const access = file?.group.access ?? media?.access;
  const path = selectedFile?.path ?? file?.uri;
  const { width, height, aperture, exposureTime, focalLength, latitude, longitude } = selectedFile ?? {};
  const editable =
    media && !media.deletedAt && !Platform.isTV && (access === 'owner' || access === 'admin' || access === 'edit');
  const updateDate = useMutation({
    mutationFn: (change: CaptureDateChange) =>
      server!.client.photo.changeCaptureDate({ photoIds: [media!.id], ...change }),
    onSuccess: () => {
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: mediaQueryKey });
      void invalidateGalleryQueries(queryClient);
      toast.success('captureDateSaved', t('gallery.capture.saved', { count: 1 }));
    },
    onError: (error) => toast.error('captureDateFailed', tApiErr(t, error, 'gallery.capture.failed')),
  });

  return (
    <Panel>
      <Header>
        <Text.H3>{t('files.info.title')}</Text.H3>
        <Button isIcon variant="tertiary" size="small" hitSlop={8} onPress={onClose} accessibilityLabel={t('close')}>
          <Icon.X size={18} aria-hidden />
        </Button>
      </Header>
      <ScrollView keyboardShouldPersistTaps="handled">
        <Details>
          {imageSettings}
          {isLoading && (
            <Text key="loading" color={theme.colors.text.secondary}>
              {t('viewer.loading')}
            </Text>
          )}
          {(isError || (!local && !server)) && (
            <Text key="error" color={theme.colors.error.default}>
              {t('viewer.noDetails')}
            </Text>
          )}

          {item && (
            <Fragment key="details">
              <Card>
                {hasSidecars && selectedFile && (
                  <FileSwitcher files={mediaFiles} value={selectedFile.id} onValueChange={setSelectedFileId} />
                )}
                <FileSummary
                  name={'originalName' in item ? item.originalName : item.name}
                  mimeType={item.mimeType}
                  extension={selectedFile?.extension.slice(1) ?? file?.type}
                  size={phone ? (details.data?.size ?? phone.size ?? undefined) : item.size}
                  isDirectory={file?.isDirectory}
                  displayable={selectedFile?.displayable}
                />
                {selectedFile && !selectedFile.available && (
                  <Text.S color={theme.colors.text.secondary}>{t('gallery.info.unavailable')}</Text.S>
                )}
                {download && !Platform.isTV && (
                  <FileFooter>
                    <ViewerFileActions
                      key={selectedFile?.id}
                      media={download}
                      onSelect={
                        hasSidecars && selectedFile && onSelectComponent
                          ? () => onSelectComponent(selectedFile.isMain ? undefined : selectedFile.id)
                          : undefined
                      }
                    />
                  </FileFooter>
                )}
              </Card>
              <DetailSection
                title={t('files.info.dates')}
                icon={Icon.CalendarDays}
                action={
                  editable && !editing ? (
                    <Button
                      variant="tertiary"
                      size="small"
                      isIcon
                      accessibilityLabel={t('gallery.capture.edit')}
                      onPress={() => setEditing(true)}
                    >
                      <Icon.Pencil size={16} aria-hidden />
                    </Button>
                  ) : null
                }
                rows={[
                  [t('gallery.info.captured'), formatDate(media?.capturedAt)],
                  [file ? t('files.info.created') : t('gallery.info.added'), formatDate(item.createdAt)],
                  [
                    t('files.info.modified'),
                    formatDate(local ? source.modifiedAt : (file?.modificationTime ?? selectedFile?.modifiedAt)),
                  ],
                ]}
              >
                {editing && editable && (
                  <CaptureDateEditor
                    initialDate={media.capturedAt ?? media.createdAt}
                    onCancel={() => setEditing(false)}
                    onSave={updateDate.mutate}
                    pending={updateDate.isPending}
                  />
                )}
              </DetailSection>
              <DetailSection
                title={t('gallery.info.properties')}
                icon={Icon.Info}
                rows={[
                  [t('gallery.info.status'), media?.deletedAt && t('gallery.info.inTrash')],
                  [t('gallery.info.dimensions'), width && height ? `${width} × ${height}` : null],
                  [t('gallery.info.preview'), selectedFile && (selectedFile.displayable ? t('yes') : t('no'))],
                  [t('gallery.info.location'), formatMediaLocation(latitude, longitude)],
                ]}
              />
              <DetailSection
                title={t('gallery.info.cameraSettings')}
                icon={Icon.Camera}
                rows={[
                  [t('gallery.info.camera'), selectedFile?.camera],
                  [t('gallery.info.lens'), selectedFile?.lens],
                  [t('gallery.info.iso'), selectedFile?.iso?.toString()],
                  [t('gallery.info.aperture'), aperture != null ? `f/${aperture}` : null],
                  [t('gallery.info.exposure'), exposureTime != null ? formatExposureTime(exposureTime) : null],
                  [t('gallery.info.focalLength'), focalLength != null ? `${focalLength} mm` : null],
                ]}
              />
              <DetailSection
                title={t('files.info.storage')}
                icon={Icon.Folder}
                rows={[
                  [t('path'), path && `/${path}`, 'stacked'],
                  [t('server'), server?.label],
                  [t('group'), file?.group.name ?? media?.groupName],
                  [t('phone.origin'), personalStatus && t('phone.status.moved')],
                  [t('phone.personalBackup'), personalStatus && t(`phone.status.${personalStatus}`)],
                  [t('files.info.access'), access && t(`files.access.${access}`)],
                ]}
              />
              <DetailSection
                title={t('files.info.identifiers')}
                icon={Icon.Fingerprint}
                rows={[
                  [t('groupId'), file?.group.id ?? media?.groupId, 'code'],
                  [
                    file ? t('files.info.checksum') : t('gallery.info.checksum'),
                    file?.md5 ?? selectedFile?.hash,
                    'code',
                  ],
                ]}
              />
            </Fragment>
          )}
        </Details>
      </ScrollView>
    </Panel>
  );
}
