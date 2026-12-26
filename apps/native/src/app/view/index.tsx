import { MediaViewer } from '@/components/media/MediaViewer';
import { viewerPage, type MediaViewerSource } from '@/components/media/MediaViewer.types';
import { useServerContext } from '@/providers/ServerProvider';
import { fileParentPath } from '@/utils/file-pages';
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

export default function ViewPage() {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    shelfId?: string | string[];
    fileUri?: string | string[];
    mediaId?: string | string[];
  }>();
  const serverId = first(params.serverId);
  const shelfId = first(params.shelfId);
  const fileUri = first(params.fileUri);
  const mediaId = first(params.mediaId);
  let source: MediaViewerSource | undefined;

  if (serverId && mediaId) {
    source = { kind: 'media', serverId, mediaId };
  } else if (serverId && shelfId && fileUri) {
    source = { kind: 'file', serverId, shelfId, fileUri };
  }

  const fileSource = source?.kind === 'file' ? source : undefined;
  const server = serverId ? servers.find((item) => item.id === serverId) : undefined;
  const directory = fileSource ? fileParentPath(fileSource.fileUri) : '';
  const siblings = useQuery({
    queryKey: [
      'viewer-file-siblings',
      fileSource?.serverId,
      server?.client.account?.id,
      fileSource?.shelfId,
      directory,
    ],
    queryFn: async () => {
      const { shelfId, serverId } = fileSource!;
      const entries = await server!.client.files.findAll({ items: [{ shelfId, path: directory }] });
      return entries
        .filter((item) => !item.isDirectory)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(({ uri }) => ({ kind: 'file' as const, serverId, shelfId, fileUri: uri }));
    },
    enabled: Boolean(server) && Boolean(fileSource),
  });
  const { items, activeIndex } = viewerPage(source, siblings.data);
  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(Platform.isTV || !fileUri ? '/gallery' : '/files');
  }, [fileUri]);
  const handleIndexChange = (index: number) => {
    const next = items[index];
    if (next?.kind !== 'file') return;
    router.setParams({ serverId: next.serverId, shelfId: next.shelfId, fileUri: next.fileUri, mediaId: undefined });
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
      {source ? (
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
