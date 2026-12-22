import { MediaViewer } from '@/components/media/MediaViewer';
import { mediaViewerSourceKey, type MediaViewerSource } from '@/components/media/MediaViewer.types';
import { useServerContext } from '@/providers/ServerProvider';
import { Button, Text, theme } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import styled from 'styled-components/native';

const Page = styled.View`
  flex: 1;
  background-color: ${theme.baseColors.base.black};
`;

const InvalidRoute = styled.View`
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: ${theme.spacing[400]};
`;

const first = (value?: string | string[]) => (Array.isArray(value) ? value[0] : value);

const parentPath = (fileUri: string) => {
  const separator = fileUri.lastIndexOf('/');
  return separator < 0 ? '' : fileUri.slice(0, separator);
};

const nameFromPath = (fileUri: string) => fileUri.split('/').pop() || fileUri;

export default function ViewPage() {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    groupId?: string | string[];
    fileUri?: string | string[];
    mediaId?: string | string[];
  }>();
  const serverId = first(params.serverId);
  const groupId = first(params.groupId);
  const fileUri = first(params.fileUri);
  const mediaId = first(params.mediaId);
  let source: MediaViewerSource | undefined;

  if (serverId && mediaId) {
    source = { kind: 'media', serverId, mediaId };
  } else if (serverId && groupId && fileUri) {
    source = { kind: 'file', serverId, groupId, fileUri };
  }

  const fileSource = source?.kind === 'file' ? source : undefined;
  const server = serverId ? servers.find((item) => item.id === serverId) : undefined;
  const directory = fileSource ? parentPath(fileSource.fileUri) : '';
  const siblings = useQuery({
    queryKey: ['viewer-file-siblings', fileSource?.serverId, fileSource?.groupId, directory],
    queryFn: () =>
      server!.client.files.findAll({
        items: [{ groupId: fileSource!.groupId, path: directory }],
      }),
    enabled: Boolean(server) && Boolean(fileSource),
  });
  const sourceKey = source ? mediaViewerSourceKey(source) : '';

  const siblingItems =
    fileSource && siblings.data
      ? siblings.data
          .filter((item) => !item.isDirectory)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map<MediaViewerSource>((item) => ({
            kind: 'file',
            serverId: fileSource.serverId,
            groupId: fileSource.groupId,
            fileUri: item.uri,
          }))
      : [];
  const items = source ? [...siblingItems] : [];
  if (source && !items.some((item) => mediaViewerSourceKey(item) === sourceKey)) {
    items.push(source);
    items.sort((a, b) => {
      if (a.kind !== 'file' || b.kind !== 'file') return 0;
      return nameFromPath(a.fileUri).localeCompare(nameFromPath(b.fileUri));
    });
  }
  const activeIndex = items.findIndex((item) => mediaViewerSourceKey(item) === sourceKey);
  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(Platform.isTV || !fileUri ? '/gallery' : '/files');
  }, [fileUri]);
  const handleIndexChange = (index: number) => {
    const next = items[index];
    if (next?.kind !== 'file') return;
    router.setParams({ serverId: next.serverId, groupId: next.groupId, fileUri: next.fileUri, mediaId: undefined });
  };
  useEffect(() => {
    if (siblings.isError) toast.error('viewerNavigationFailed', t('viewer.navFailed'));
  }, [siblings.isError, t]);

  return (
    <Page>
      <Stack.Screen
        options={{
          headerShown: false,
          navigationBarHidden: true,
        }}
      />
      {source && activeIndex >= 0 ? (
        <MediaViewer items={items} index={activeIndex} onIndexChange={handleIndexChange} onClose={handleBack} />
      ) : (
        <InvalidRoute>
          <Text color={theme.colors.text.light}>{t('viewer.invalidLink')}</Text>
          <Button center onPress={handleBack}>
            {t('close')}
          </Button>
        </InvalidRoute>
      )}
    </Page>
  );
}
