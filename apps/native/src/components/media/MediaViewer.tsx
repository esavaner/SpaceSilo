import { MarkdownContent } from '@/components/MarkdownContent';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { getFileMimeType, getFileExtension, getViewerFileKind, type ViewerFileKind } from '@repo/shared/common';
import { Button, Icon, SideDrawer, Text, theme, useThemeColors } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useQuery } from '@tanstack/react-query';
import { useEvent } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Modal, Platform, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import styled from 'styled-components/native';
import { MediaViewerInfo } from './MediaViewerInfo';
import { mediaViewerSourceKey, type MediaViewerSource } from './MediaViewer.types';

const MAX_TEXT_PREVIEW_SIZE = 2 * 1024 * 1024;
const VIEWER_QUERY_STALE_TIME = 5 * 60 * 1000;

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
  local: boolean;
};

type MediaViewerProps = {
  items: MediaViewerSource[];
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose?: () => void;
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
  padding: ${theme.spacing[200]} ${theme.spacing[400]};
`;

const NavigationLabel = styled.View`
  min-width: 0;
  flex: 1;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  margin-right: ${theme.spacing[300]};
  padding: ${theme.spacing[100]} ${theme.spacing[300]};
`;

const ControlButtons = styled.View`
  flex-shrink: 0;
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

const ImageTarget = styled.View`
  flex: 1;
  width: 100%;
`;

const ImageLoader = styled.View`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  align-items: center;
  justify-content: center;
`;

const PagerPage = styled.View`
  position: absolute;
  top: 0;
  bottom: 0;
`;

const PagerViewport = styled.View`
  flex: 1;
  width: 100%;
  overflow: hidden;
`;

const GestureArea = styled.View`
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
  const server = source.kind === 'device-media' ? undefined : servers.find((item) => item.id === source.serverId);
  const key = mediaViewerSourceKey(source);

  const query = useQuery({
    queryKey:
      source.kind === 'device-media'
        ? ['viewer-device', source.id, source.uri]
        : source.kind === 'file'
          ? ['viewer-file', source.serverId, source.groupId, source.fileUri]
          : ['viewer-media', source.serverId, source.mediaId],
    queryFn: async (): Promise<ResolvedMedia> => {
      if (source.kind === 'device-media') {
        return {
          key,
          kind: getViewerFileKind(source.name, source.mimeType),
          name: source.name,
          serverId: 'device',
          size: source.size,
          mimeType: source.mimeType,
          uri: source.uri,
          getHeaders: () => ({}),
          download: async () => {
            const response = await fetch(source.uri);
            return response.blob();
          },
          readText: async () => {
            const response = await fetch(source.uri);
            return response.text();
          },
          local: true,
        };
      }

      if (!server) throw new Error(`Server connection ${source.serverId} not found`);

      if (source.kind === 'file') {
        const file = { groupId: source.groupId, fileUri: source.fileUri };
        const metadata = await server.client.files.info(file);
        const mimeType = metadata.mimeType ?? getFileMimeType(metadata.name);
        const viewerToken = Platform.OS === 'web' ? (await server.client.files.viewerToken(file)).token : undefined;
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
          local: false,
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
        local: false,
      };
    },
    enabled: source.kind === 'device-media' || Boolean(server),
    staleTime: VIEWER_QUERY_STALE_TIME,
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
    if (media.local) {
      return new File(media.uri);
    }
    const directory = new Directory(cache ? Paths.cache : Paths.document, cache ? 'viewer' : 'downloads');
    directory.create({ idempotent: true, intermediates: true });
    return File.downloadFileAsync(media.uri, new File(directory, safeFileName(media.name)), {
      headers: media.getHeaders(),
      idempotent: true,
    });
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
      const Sharing = await import('expo-sharing');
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
        {!media.local && !Platform.isTV ? (
          <Button onPress={runDownload} loading={pending === 'download'} disabled={Boolean(pending)}>
            <Icon.Download size={18} color={colors.text.inverted} aria-hidden />
            {t('viewer.download')}
          </Button>
        ) : null}
        {Platform.OS !== 'web' && !Platform.isTV ? (
          <Button variant="secondary" onPress={shareNative} loading={pending === 'share'} disabled={Boolean(pending)}>
            <Icon.Share size={18} color={colors.text.default} aria-hidden />
            {t('viewer.openWithAction')}
          </Button>
        ) : null}
      </Actions>
    </ViewerCard>
  );
}

function ImageRenderer({ media }: { media: ResolvedMedia }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const authorization = Platform.OS === 'web' ? undefined : media.getHeaders().Authorization;
  const source = useMemo(
    () => ({
      uri: media.previewUri ?? media.uri,
      ...(authorization ? { headers: { Authorization: authorization } } : {}),
    }),
    [authorization, media.previewUri, media.uri]
  );

  useEffect(() => {
    setFailed(false);
    setLoading(true);
  }, [media.key]);

  if (failed) {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.imageUnavailable')} />
      </Centered>
    );
  }

  return (
    <ImageTarget>
      <Image
        source={source}
        cachePolicy="memory-disk"
        contentFit="contain"
        onLoadStart={() => setLoading(true)}
        onLoadEnd={() => setLoading(false)}
        onError={() => {
          setFailed(true);
          setLoading(false);
        }}
        accessibilityLabel={media.name}
        style={{ width: '100%', height: '100%' }}
      />
      {loading ? (
        <ImageLoader pointerEvents="none">
          <ActivityIndicator size="large" color={colors.text.inverted} />
        </ImageLoader>
      ) : null}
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
  const colors = useThemeColors();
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
  if (text.isLoading) {
    return (
      <Centered>
        <ActivityIndicator size="large" color={colors.text.inverted} />
      </Centered>
    );
  }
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

type ResolvedMediaResult = ReturnType<typeof useResolvedMedia>;

function ViewerContent({ resolved }: { resolved: ResolvedMediaResult }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { data: media, isLoading, isError, refetch, server } = resolved;

  if (!server) {
    return (
      <Centered>
        <ViewerMessage title={t('viewer.unavailable')} message={t('viewer.serverUnavailable')} />
      </Centered>
    );
  }
  if (isLoading) {
    return (
      <Centered>
        <ActivityIndicator size="large" color={colors.text.inverted} />
      </Centered>
    );
  }
  if (isError || !media) {
    return (
      <Centered>
        <ViewerMessage
          title={t('viewer.unavailable')}
          message={t('viewer.loadFailed')}
          onRetry={() => void refetch()}
        />
      </Centered>
    );
  }

  switch (media.kind) {
    case 'image':
      return <ImageRenderer media={media} />;
    case 'video':
      return <PlaybackRenderer media={media} audio={false} />;
    case 'audio':
      return <PlaybackRenderer media={media} audio />;
    case 'pdf':
      return <PdfRenderer media={media} />;
    case 'markdown':
      return <TextRenderer media={media} markdown />;
    case 'text':
      return <TextRenderer media={media} />;
    default:
      return (
        <Centered>
          <FileActions media={media} reason={t('viewer.unsupported')} />
        </Centered>
      );
  }
}

function ViewerPage({ source }: { source: MediaViewerSource }) {
  const resolved = useResolvedMedia(source);
  return <ViewerContent resolved={resolved} />;
}

function ViewerPager({
  items,
  index,
  onIndexChange,
  onImagePress,
  interactive,
  animated,
  imageActive,
}: {
  items: MediaViewerSource[];
  index: number;
  onIndexChange: (index: number) => void;
  onImagePress: () => void;
  interactive: boolean;
  animated: boolean;
  imageActive: boolean;
}) {
  const { width } = useWindowDimensions();
  const position = useSharedValue(index);
  const gestureStart = useSharedValue(index);
  const targetIndexRef = useRef(index);
  const onIndexChangeRef = useRef(onIndexChange);
  onIndexChangeRef.current = onIndexChange;

  const commitIndex = useCallback((nextIndex: number) => {
    targetIndexRef.current = nextIndex;
    onIndexChangeRef.current(nextIndex);
  }, []);

  useEffect(() => {
    const targetIndex = Math.max(0, Math.min(index, items.length - 1));
    if (targetIndex === targetIndexRef.current) return;

    const previousIndex = targetIndexRef.current;
    targetIndexRef.current = targetIndex;
    const step = targetIndex - previousIndex;
    cancelAnimation(position);
    if (!animated || Math.abs(step) !== 1 || width <= 0) {
      position.value = targetIndex;
      return;
    }

    position.value = withTiming(targetIndex, { duration: 220, easing: Easing.out(Easing.cubic) });
  }, [animated, index, items.length, position, width]);

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -position.value * width }],
  }));
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(interactive && items.length > 1 && width > 0)
        .maxPointers(1)
        .activeOffsetX([-12, 12])
        .failOffsetY([-24, 24])
        .onStart(() => {
          gestureStart.value = position.value;
        })
        .onUpdate((event) => {
          let nextOffset = event.translationX;
          if (!hasPrevious && nextOffset > 0) nextOffset = Math.min(nextOffset * 0.2, width * 0.12);
          if (!hasNext && nextOffset < 0) nextOffset = Math.max(nextOffset * 0.2, -width * 0.12);
          position.value = gestureStart.value - nextOffset / width;
        })
        .onEnd((event) => {
          const threshold = width * 0.2;
          let nextIndex = index;
          if (hasPrevious && (event.translationX > threshold || event.velocityX > 650)) {
            nextIndex = index - 1;
          } else if (hasNext && (event.translationX < -threshold || event.velocityX < -650)) {
            nextIndex = index + 1;
          }

          if (nextIndex === index) {
            position.value = withTiming(index, { duration: 180, easing: Easing.out(Easing.cubic) });
            return;
          }

          position.value = withTiming(nextIndex, { duration: 180, easing: Easing.out(Easing.cubic) }, (finished) => {
            if (finished) scheduleOnRN(commitIndex, nextIndex);
          });
        })
        .onFinalize((_, success) => {
          if (!success) {
            position.value = withTiming(index, { duration: 180, easing: Easing.out(Easing.cubic) });
          }
        }),
    [commitIndex, gestureStart, hasNext, hasPrevious, index, interactive, items.length, position, width]
  );
  const tapGesture = useMemo(
    () => Gesture.Tap().enabled(imageActive).maxDistance(10).runOnJS(true).onEnd(onImagePress),
    [imageActive, onImagePress]
  );
  const gesture = useMemo(() => Gesture.Race(panGesture, tapGesture), [panGesture, tapGesture]);

  const track = (
    <Animated.View style={[{ width: '100%', height: '100%', overflow: 'visible' }, trackStyle]}>
      {[-1, 0, 1].map((relativeIndex) => {
        const itemIndex = index + relativeIndex;
        const item = items[itemIndex];
        if (!item) return null;
        return (
          <PagerPage key={mediaViewerSourceKey(item)} style={{ left: itemIndex * width, width }}>
            <ViewerPage source={item} />
          </PagerPage>
        );
      })}
    </Animated.View>
  );

  return (
    <PagerViewport>
      <GestureDetector gesture={gesture} touchAction="pan-y" userSelect="none">
        <GestureArea collapsable={false}>{track}</GestureArea>
      </GestureDetector>
    </PagerViewport>
  );
}

function MediaViewerShell({
  items,
  index,
  onIndexChange,
  onClose,
  presentation,
}: Omit<MediaViewerProps, 'items' | 'index'> & {
  items: MediaViewerSource[];
  index: number;
  presentation: 'screen' | 'modal';
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const source = items[index];
  const currentKey = source ? mediaViewerSourceKey(source) : '';
  const resolved = useResolvedMedia(source);
  const media = resolved.data;
  const [controlsVisible, setControlsVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const mobile = Platform.OS !== 'web' || width < theme.breakpointNumbers.sm;
  const showSideNavigation = items.length > 1 && (Platform.isTV || !mobile || presentation === 'screen');
  const title =
    media?.name ??
    (source.kind === 'device-media'
      ? source.name
      : source.kind === 'file'
        ? source.fileUri.split('/').pop() || source.fileUri
        : t('viewer.title'));
  const toggleControls = () => setControlsVisible((visible) => !visible);

  useEffect(() => {
    setControlsVisible(true);
    setInfoOpen(false);
  }, [currentKey]);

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

  return (
    <Root>
      {controlsVisible ? (
        <TopControls
          style={
            presentation === 'modal' ? { paddingTop: insets.top + Number.parseFloat(theme.spacing[200]) } : undefined
          }
        >
          <NavigationLabel pointerEvents="none">
            <Text.S color={theme.colors.text.inverted} numberOfLines={1} style={{ flex: 1 }}>
              {title}
            </Text.S>
            <Text.Caption color={theme.colors.text.inverted}>
              {index + 1} / {items.length}
            </Text.Caption>
          </NavigationLabel>
          <ControlButtons>
            <Button
              variant="tertiary"
              size="small"
              onPress={() => setInfoOpen(true)}
              accessibilityLabel={t('viewer.info')}
              accessibilityState={{ expanded: infoOpen }}
            >
              <Icon.Info size={18} color={colors.text.inverted} aria-hidden />
            </Button>
            {onClose ? (
              <Button
                variant="tertiary"
                size="small"
                onPress={onClose}
                accessibilityLabel={t('viewer.close')}
                hasTVPreferredFocus={Platform.isTV}
              >
                <Icon.X size={18} color={colors.text.inverted} aria-hidden />
              </Button>
            ) : null}
          </ControlButtons>
        </TopControls>
      ) : null}

      <ViewerStage>
        <ViewerPager
          items={items}
          index={index}
          onIndexChange={onIndexChange}
          onImagePress={toggleControls}
          interactive={mobile && !Platform.isTV && !infoOpen}
          animated
          imageActive={media?.kind === 'image' && !infoOpen}
        />
      </ViewerStage>

      {controlsVisible && showSideNavigation ? (
        <>
          <SideControl pointerEvents="box-none">
            <Button
              variant="tertiary"
              size="small"
              style={[!hasPrevious && { opacity: 0.5 }]}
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
              style={[!hasNext && { opacity: 0.5 }]}
              disabled={!hasNext}
              onPress={() => onIndexChange(index + 1)}
              accessibilityLabel={t('viewer.next')}
            >
              <Icon.ChevronRight size={24} color={colors.text.inverted} aria-hidden />
            </Button>
          </SideControl>
        </>
      ) : null}

      <SideDrawer
        open={infoOpen}
        side="right"
        mode="overlay"
        width={Math.min(width, 480)}
        onClose={() => setInfoOpen(false)}
        panel={<MediaViewerInfo key={currentKey} source={source} onClose={() => setInfoOpen(false)} />}
      />
    </Root>
  );
}

export function MediaViewer({ items, index, onClose, onIndexChange, presentation = 'screen' }: MediaViewerProps) {
  const activeIndex = index !== null && index >= 0 && index < items.length ? index : null;
  if (activeIndex === null) return null;

  const content = (
    <MediaViewerShell
      items={items}
      index={activeIndex}
      onIndexChange={onIndexChange}
      onClose={onClose}
      presentation={presentation}
    />
  );

  return presentation === 'modal' ? (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>{content}</GestureHandlerRootView>
    </Modal>
  ) : (
    content
  );
}
