import { MarkdownContent } from '@/components/MarkdownContent';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { getFileMimeType, getFileExtension, getViewerFileKind, type ViewerFileKind } from '@repo/shared/common';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useQuery } from '@tanstack/react-query';
import { useEvent } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import * as Sharing from 'expo-sharing';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Modal, Platform } from 'react-native';
import { Directions, Gesture, GestureDetector } from 'react-native-gesture-handler';
import styled from 'styled-components/native';
import { MediaViewerInfo } from './MediaViewerInfo';
import { mediaViewerSourceKey, type MediaViewerSource } from './MediaViewer.types';

const MAX_TEXT_PREVIEW_SIZE = 2 * 1024 * 1024;

type ResolvedMedia = {
  key: string;
  kind: ViewerFileKind;
  name: string;
  serverId: string;
  size: number;
  mimeType: string;
  uri: string;
  previewUri?: string;
  getHeaders: () => Record<string, string>;
  download: () => Promise<Blob>;
  readText: () => Promise<string>;
};

type MediaViewerProps = {
  items: MediaViewerSource[];
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose?: () => void;
  onTitleChange?: (title: string) => void;
  presentation?: 'screen' | 'modal';
};

const Root = styled.View`
  position: relative;
  flex: 1;
  align-items: center;
  justify-content: center;
  background-color: ${theme.baseColors.base.black};
`;

const ViewerStage = styled.View`
  flex: 1;
  width: 100%;
`;

const TopControls = styled.View`
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 20;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: ${theme.spacing[400]};
`;

const ItemCount = styled.View`
  border-radius: ${theme.radius.full};
  padding: ${theme.spacing[100]} ${theme.spacing[300]};
  background-color: ${theme.colors.surface.darker};
`;

const ControlButtons = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

const SideControl = styled.View<{ $right?: boolean }>`
  position: absolute;
  ${
    Platform.OS === 'web'
      ? `top: 50%; height: ${theme.spacing[1200]}; margin-top: -${theme.spacing[600]};`
      : 'top: 0; bottom: 0;'
  }
  ${({ $right }) => ($right ? 'right: 0;' : 'left: 0;')}
  z-index: ${theme.zIndex.raised};
  justify-content: center;
  padding: 0 ${theme.spacing[400]};
`;

const Centered = styled.View`
  flex: 1;
  width: 100%;
  align-items: center;
  justify-content: center;
  padding: ${theme.spacing[400]};
`;

const ImageTarget = styled.Pressable`
  flex: 1;
  width: 100%;
`;

const ViewerCard = styled.View`
  width: 100%;
  max-width: 520px;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border-radius: ${theme.radius[300]};
  border-width: ${theme.borderWeight[25]};
  border-color: ${theme.colors.border.default};
  background-color: ${theme.colors.surface.default};
`;

const CardHeading = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const Details = styled.View`
  gap: ${theme.spacing[200]};
`;

const DetailRow = styled.View`
  flex-direction: row;
  justify-content: space-between;
  gap: ${theme.spacing[400]};
`;

const DetailValue = styled.View`
  flex: 1;
  align-items: flex-end;
`;

const Actions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

const TextScroll = styled.ScrollView`
  width: 100%;
`;

const TextPage = styled.View`
  width: 100%;
  max-width: 960px;
  min-height: 100%;
  margin: 0 auto;
  padding: ${theme.spacing[400]};
  background-color: ${theme.colors.surface.default};
`;

const PlayerShell = styled.View<{ $audio: boolean }>`
  flex: 1;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[300]};
  padding: ${({ $audio }) => ($audio ? theme.spacing[600] : '0px')};
`;

const AudioDetails = styled.View`
  align-items: center;
  gap: ${theme.spacing[100]};
`;

const safeFileName = (name: string) => {
  const sanitized = [...name.replace(/[<>:"/\\|?*]/g, '_')]
    .map((character) => (character.charCodeAt(0) < 32 ? '_' : character))
    .join('');
  return sanitized || 'download';
};

const useResolvedMedia = (source: MediaViewerSource) => {
  const { servers } = useServerContext();
  const server = servers.find((item) => item.id === source.serverId);
  const key = mediaViewerSourceKey(source);

  const query = useQuery({
    queryKey:
      source.kind === 'file'
        ? ['viewer-file', source.serverId, source.groupId, source.fileUri]
        : ['viewer-media', source.serverId, source.mediaId],
    queryFn: async (): Promise<ResolvedMedia> => {
      if (!server) throw new Error(`Server connection ${source.serverId} not found`);

      if (source.kind === 'file') {
        const file = { groupId: source.groupId, fileUri: source.fileUri };
        const metadata = await server.client.files.info(file);
        const mimeType = metadata.mimeType ?? getFileMimeType(metadata.name);
        const viewerToken =
          Platform.OS === 'web' ? (await server.client.files.viewerToken(file)).token : undefined;
        return {
          key,
          kind: getViewerFileKind(metadata.name, mimeType),
          name: metadata.name,
          serverId: source.serverId,
          size: metadata.size ?? 0,
          mimeType,
          uri: server.client.files.downloadUrl(file, viewerToken),
          getHeaders: () => server.client.getAuthHeaders(),
          download: () => server.client.files.download(file),
          readText: () => server.client.files.downloadText(file),
        };
      }

      const metadata = await server.client.photo.info(source.mediaId);
      const file = metadata.files.find((item) => item.isMain) ?? metadata.files[0];
      if (!file) throw new Error(`Media ${source.mediaId} has no files`);
      const mimeType = file.mimeType ?? getFileMimeType(file.originalName);
      const kind = getViewerFileKind(file.originalName, mimeType, { previewAvailable: file.displayable });
      const viewerToken =
        Platform.OS === 'web' ? (await server.client.photo.viewerToken(source.mediaId)).token : undefined;
      return {
        key,
        kind,
        name: file.originalName,
        serverId: source.serverId,
        size: file.size,
        mimeType,
        uri: server.client.photo.fileUrl(source.mediaId, viewerToken),
        previewUri:
          kind === 'image' && file.displayable
            ? server.client.photo.previewUrl(source.mediaId, viewerToken)
            : undefined,
        getHeaders: () => server.client.getAuthHeaders(),
        download: () => server.client.photo.download(source.mediaId),
        readText: () => server.client.photo.downloadText(source.mediaId),
      };
    },
    enabled: Boolean(server),
  });

  return { ...query, server };
};

function ViewerMessage({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  return (
    <ViewerCard>
      <CardHeading>
        <Icon.TriangleExclamationPoint color={colors.text.danger} size={24} aria-hidden />
        <Text.H3>{title}</Text.H3>
      </CardHeading>
      <Text color={theme.colors.text.secondary}>{message}</Text>
      {onRetry ? (
        <Actions>
          <Button variant="secondary" onPress={onRetry}>
            {t('common.actions.retry')}
          </Button>
        </Actions>
      ) : null}
    </ViewerCard>
  );
}

function FileActions({ media, reason }: { media: ResolvedMedia; reason?: string }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const [pending, setPending] = useState<'download' | 'share'>();

  const downloadWeb = async () => {
    const blob = await media.download();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = media.name;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const downloadNative = async (cache: boolean) => {
    const directory = new Directory(cache ? Paths.cache : Paths.document, cache ? 'viewer' : 'downloads');
    directory.create({ idempotent: true, intermediates: true });
    return File.downloadFileAsync(
      media.uri,
      new File(directory, safeFileName(media.name)),
      {
        headers: media.getHeaders(),
        idempotent: true,
      }
    );
  };

  const runDownload = async () => {
    setPending('download');
    try {
      if (Platform.OS === 'web') {
        await downloadWeb();
      } else {
        await downloadNative(false);
      }
      toast.success(t('viewer.downloaded', { name: media.name }));
    } catch (error) {
      console.error('Failed to download viewer file', error);
      toast.error(t('viewer.downloadFailed'));
    } finally {
      setPending(undefined);
    }
  };

  const shareNative = async () => {
    setPending('share');
    try {
      const available = await Sharing.isAvailableAsync();
      if (!available) {
        toast.error(t('viewer.openUnavailable'));
        return;
      }
      const file = await downloadNative(true);
      await Sharing.shareAsync(file.uri, {
        mimeType: media.mimeType,
        dialogTitle: t('viewer.openWith', { name: media.name }),
      });
    } catch (error) {
      console.error('Failed to open viewer file', error);
      toast.error(t('viewer.openFailed'));
    } finally {
      setPending(undefined);
    }
  };

  const extension = getFileExtension(media.name).slice(1);
  const type = media.mimeType || extension || '-';

  return (
    <ViewerCard>
      <CardHeading>
        <Icon.FileText size={28} color={colors.text.brand} aria-hidden />
        <Text.H3 numberOfLines={2} style={{ flex: 1 }}>
          {media.name}
        </Text.H3>
      </CardHeading>
      {reason ? <Text color={theme.colors.text.secondary}>{reason}</Text> : null}
      <Details>
        <DetailRow>
          <Text.S color={theme.colors.text.secondary}>{t('common.labels.name')}</Text.S>
          <DetailValue>
            <Text.S numberOfLines={2}>{media.name}</Text.S>
          </DetailValue>
        </DetailRow>
        <DetailRow>
          <Text.S color={theme.colors.text.secondary}>{t('viewer.size')}</Text.S>
          <Text.S>{fileSize(media.size)}</Text.S>
        </DetailRow>
        <DetailRow>
          <Text.S color={theme.colors.text.secondary}>{t('viewer.type')}</Text.S>
          <DetailValue>
            <Text.S numberOfLines={2}>{type}</Text.S>
          </DetailValue>
        </DetailRow>
      </Details>
      <Actions>
        <Button onPress={runDownload} loading={pending === 'download'} disabled={Boolean(pending)}>
          <Icon.Download size={18} color={colors.text.inverted} aria-hidden />
          {t('viewer.download')}
        </Button>
        {Platform.OS !== 'web' ? (
          <Button
            variant="secondary"
            onPress={shareNative}
            loading={pending === 'share'}
            disabled={Boolean(pending)}
          >
            <Icon.Share size={18} color={colors.text.default} aria-hidden />
            {t('viewer.openWithAction')}
          </Button>
        ) : null}
      </Actions>
    </ViewerCard>
  );
}

function ImageRenderer({ media, onPress }: { media: ResolvedMedia; onPress: () => void }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);

  useEffect(() => setFailed(false), [media.key]);

  if (failed) {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.imageUnavailable')} />
      </Centered>
    );
  }

  return (
    <ImageTarget onPress={onPress} accessibilityRole="button">
      <Image
        source={{ uri: media.previewUri ?? media.uri, headers: media.getHeaders() }}
        cachePolicy="memory-disk"
        contentFit="contain"
        onError={() => setFailed(true)}
        accessibilityLabel={media.name}
        style={{ width: '100%', height: '100%' }}
      />
    </ImageTarget>
  );
}

function PlaybackRenderer({ media, audio }: { media: ResolvedMedia; audio: boolean }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const headers = media.getHeaders();
  const player = useVideoPlayer(
    {
      uri: media.uri,
      ...(Platform.OS !== 'web' ? { headers } : {}),
      metadata: { title: media.name },
    },
    (instance) => {
      instance.loop = false;
    }
  );
  const playback = useEvent(player, 'statusChange', { status: player.status });

  if (playback.status === 'error') {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.playbackUnavailable')} />
      </Centered>
    );
  }

  return (
    <PlayerShell $audio={audio}>
      {audio ? (
        <AudioDetails>
          <Icon.Music color={colors.text.inverted} size={42} aria-hidden />
          <Text.H3 color={theme.colors.text.inverted} center>
            {media.name}
          </Text.H3>
        </AudioDetails>
      ) : null}
      <VideoView
        player={player}
        contentFit="contain"
        nativeControls
        fullscreenOptions={{ enable: true }}
        style={{ width: '100%', height: audio ? 96 : '100%' }}
      />
    </PlayerShell>
  );
}

function TextRenderer({ media, markdown = false }: { media: ResolvedMedia; markdown?: boolean }) {
  const { t } = useTranslation();
  const text = useQuery({
    queryKey: ['viewer-text', media.serverId, media.key],
    queryFn: media.readText,
    enabled: media.size <= MAX_TEXT_PREVIEW_SIZE,
  });

  if (media.size > MAX_TEXT_PREVIEW_SIZE) {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.textTooLarge')} />
      </Centered>
    );
  }
  if (text.isLoading) return <ActivityIndicator size="large" />;
  if (text.isError) {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.textUnavailable')} />
      </Centered>
    );
  }

  return (
    <TextScroll>
      <TextPage>
        {markdown ? (
          <MarkdownContent markdown={text.data ?? ''} />
        ) : (
          <Text selectable style={{ fontFamily: 'monospace' }}>
            {text.data}
          </Text>
        )}
      </TextPage>
    </TextScroll>
  );
}

function PdfRenderer({ media }: { media: ResolvedMedia }) {
  const { t } = useTranslation();

  if (Platform.OS !== 'web') {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.pdfNative')} />
      </Centered>
    );
  }
  return <iframe title={media.name} src={media.uri} style={{ width: '100%', height: '100%', border: 0 }} />;
}

function MediaViewerShell({
  items,
  index,
  onIndexChange,
  onClose,
  onTitleChange,
  presentation,
}: Omit<MediaViewerProps, 'items' | 'index'> & {
  items: MediaViewerSource[];
  index: number;
  presentation: 'screen' | 'modal';
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const source = items[index];
  const currentKey = source ? mediaViewerSourceKey(source) : '';
  const { data: media, isLoading, isError, refetch, server } = useResolvedMedia(source);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const controlStyle = { backgroundColor: colors.surface.darker, borderRadius: 999 };

  useEffect(() => {
    setControlsVisible(true);
    setInfoOpen(false);
  }, [currentKey]);

  useEffect(() => {
    if (media?.name) onTitleChange?.(media.name);
  }, [media?.name, onTitleChange]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (infoOpen) {
          setInfoOpen(false);
        } else {
          onClose?.();
        }
        return;
      }
      if (infoOpen) return;
      if (event.key === 'ArrowLeft' && hasPrevious) {
        event.preventDefault();
        onIndexChange(index - 1);
      } else if (event.key === 'ArrowRight' && hasNext) {
        event.preventDefault();
        onIndexChange(index + 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasNext, hasPrevious, index, infoOpen, onClose, onIndexChange]);

  const swipeGesture = Gesture.Exclusive(
    Gesture.Fling()
      .runOnJS(true)
      .enabled(Platform.OS !== 'web' && !infoOpen && hasPrevious)
      .direction(Directions.RIGHT)
      .onEnd(() => onIndexChange(index - 1)),
    Gesture.Fling()
      .runOnJS(true)
      .enabled(Platform.OS !== 'web' && !infoOpen && hasNext)
      .direction(Directions.LEFT)
      .onEnd(() => onIndexChange(index + 1))
  );

  let content;
  if (!server) {
    content = (
      <Centered>
        <ViewerMessage title={t('viewer.unavailable')} message={t('viewer.serverUnavailable')} />
      </Centered>
    );
  } else if (isLoading) {
    content = <ActivityIndicator size="large" />;
  } else if (isError || !media) {
    content = (
      <Centered>
        <ViewerMessage title={t('viewer.unavailable')} message={t('viewer.loadFailed')} onRetry={() => void refetch()} />
      </Centered>
    );
  } else {
    switch (media.kind) {
      case 'image':
        content = <ImageRenderer media={media} onPress={() => setControlsVisible((visible) => !visible)} />;
        break;
      case 'video':
        content = <PlaybackRenderer media={media} audio={false} />;
        break;
      case 'audio':
        content = <PlaybackRenderer media={media} audio />;
        break;
      case 'pdf':
        content = <PdfRenderer media={media} />;
        break;
      case 'markdown':
        content = <TextRenderer media={media} markdown />;
        break;
      case 'text':
        content = <TextRenderer media={media} />;
        break;
      default:
        content = (
          <Centered>
            <FileActions media={media} reason={t('viewer.unsupported')} />
          </Centered>
        );
    }
  }

  return (
    <Root>
      <GestureDetector gesture={swipeGesture}>
        <ViewerStage>{content}</ViewerStage>
      </GestureDetector>

      {controlsVisible ? (
        <>
          <TopControls pointerEvents="box-none">
            <ItemCount>
              <Text.S color={theme.colors.text.inverted}>
                {index + 1} / {items.length}
              </Text.S>
            </ItemCount>
            <ControlButtons>
              <Button
                variant="tertiary"
                size="small"
                style={controlStyle}
                onPress={() => setInfoOpen(true)}
                accessibilityLabel={t('viewer.info')}
              >
                <Icon.Info size={18} color={colors.text.inverted} aria-hidden />
              </Button>
              {presentation === 'modal' && onClose ? (
                <Button
                  variant="tertiary"
                  size="small"
                  style={controlStyle}
                  onPress={onClose}
                  accessibilityLabel={t('viewer.close')}
                >
                  <Icon.X size={18} color={colors.text.inverted} aria-hidden />
                </Button>
              ) : null}
            </ControlButtons>
          </TopControls>

          <SideControl pointerEvents="box-none">
            <Button
              variant="tertiary"
              size="small"
              style={[controlStyle, !hasPrevious && { opacity: 0.5 }]}
              disabled={!hasPrevious}
              onPress={() => onIndexChange(index - 1)}
              accessibilityLabel={t('viewer.previous')}
            >
              <Icon.ChevronLeft size={24} color={colors.text.inverted} aria-hidden />
            </Button>
          </SideControl>

          <SideControl $right pointerEvents="box-none">
            <Button
              variant="tertiary"
              size="small"
              style={[controlStyle, !hasNext && { opacity: 0.5 }]}
              disabled={!hasNext}
              onPress={() => onIndexChange(index + 1)}
              accessibilityLabel={t('viewer.next')}
            >
              <Icon.ChevronRight size={24} color={colors.text.inverted} aria-hidden />
            </Button>
          </SideControl>
        </>
      ) : null}

      {infoOpen ? (
        <MediaViewerInfo key={currentKey} source={source} onClose={() => setInfoOpen(false)} />
      ) : null}
    </Root>
  );
}

export function MediaViewer({
  items,
  index,
  onClose,
  onIndexChange,
  onTitleChange,
  presentation = 'screen',
}: MediaViewerProps) {
  const activeIndex = index !== null && index >= 0 && index < items.length ? index : null;
  if (activeIndex === null) return null;

  const content = (
    <MediaViewerShell
      items={items}
      index={activeIndex}
      onIndexChange={onIndexChange}
      onClose={onClose}
      onTitleChange={onTitleChange}
      presentation={presentation}
    />
  );

  return presentation === 'modal' ? (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      {content}
    </Modal>
  ) : (
    content
  );
}
