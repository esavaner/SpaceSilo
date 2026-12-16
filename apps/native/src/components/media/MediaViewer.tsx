import { ActionRow, CompactStack, Row } from '../layout';
import { MarkdownContent } from '@/components/MarkdownContent';
import { resolveDeviceMediaItemDetails } from '@/lib/device-media-library';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { getSlideshowAdvanceIndex, getTvViewerAction } from '@/utils/viewer-slideshow';
import { getSlideshowDurationSeconds } from '@/utils/viewer-slideshow-settings';
import { getFileMimeType, getFileExtension, getViewerFileKind, type ViewerFileKind } from '@repo/shared/common';
import { Button, Icon, LoadingState, SideDrawer, Text, theme, useThemeColors } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useQuery } from '@tanstack/react-query';
import { useEvent, useEventListener } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { VideoView, useVideoPlayer } from 'expo-video';
import {
  forwardRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Platform,
  TVFocusGuideView,
  useTVEventHandler,
  useWindowDimensions,
} from 'react-native';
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
import { mediaViewerSourceKey, mediaViewerSourceNeedsServer, type MediaViewerSource } from './MediaViewer.types';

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
  onLoadMore?: () => void;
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
  margin-right: ${theme.spacing[300]};
  padding: ${theme.spacing[100]} ${theme.spacing[300]};
`;

const ControlButtons = styled.View`
  flex-shrink: 0;
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

const BottomControls = styled.View`
  position: absolute;
  right: 0;
  bottom: 0;
  z-index: ${theme.zIndex.raised};
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
`;

const TvContentFocusTarget = styled.View`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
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
  border-color: ${theme.colors.neutral.base};
  background-color: ${theme.colors.surface.default};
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
          ? ['viewer-file', source.serverId, source.groupId, source.fileUri, source.trashId]
          : ['viewer-media', source.serverId, source.mediaId],
    queryFn: async (): Promise<ResolvedMedia> => {
      if (source.kind === 'device-media') {
        const deviceItem = source.deviceItem ? await resolveDeviceMediaItemDetails(source.deviceItem) : null;
        const uri = deviceItem?.uri ?? source.uri;
        const name = deviceItem?.filename || source.name;
        return {
          key,
          kind: getViewerFileKind(name, source.mimeType),
          name,
          serverId: 'device',
          size: deviceItem?.size ?? source.size,
          mimeType: getFileMimeType(name),
          uri,
          getHeaders: () => ({}),
          download: async () => {
            const response = await fetch(uri);
            return response.blob();
          },
          readText: async () => {
            const response = await fetch(uri);
            return response.text();
          },
          local: true,
        };
      }

      if (!server) throw new Error(`Server connection ${source.serverId} not found`);

      if (source.kind === 'file') {
        const file = { groupId: source.groupId, fileUri: source.fileUri, trashId: source.trashId };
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
      const revision = file.displayable ? metadata.previewRevision : undefined;
      const kind = getViewerFileKind(file.originalName, mimeType, { previewAvailable: revision !== undefined });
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
          kind === 'image' && revision !== undefined
            ? server.client.photo.previewUrl(source.mediaId, revision, viewerToken)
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

  return { ...query, server, serverUnavailable: mediaViewerSourceNeedsServer(source) && !server };
};

function ViewerMessage({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  return (
    <ViewerCard>
      <Row>
        <Icon.TriangleExclamationPoint color={colors.error.default} size={24} aria-hidden />
        <Text.H3>{title}</Text.H3>
      </Row>
      <Text color={theme.colors.text.secondary}>{message}</Text>
      {onRetry ? (
        <ActionRow>
          <Button variant="secondary" onPress={onRetry}>
            {t('retry')}
          </Button>
        </ActionRow>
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
        toast.error(t('viewer.noSharing'));
        return;
      }
      const file = await downloadNative(true);
      await Sharing.shareAsync(file.uri, {
        mimeType: media.mimeType,
        dialogTitle: t('viewer.openNamed', { name: media.name }),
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
      <Row>
        <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
        <Text.H3 numberOfLines={2} style={{ flex: 1 }}>
          {media.name}
        </Text.H3>
      </Row>
      {reason ? <Text color={theme.colors.text.secondary}>{reason}</Text> : null}
      <CompactStack>
        <DetailRow>
          <Text.S color={theme.colors.text.secondary}>{t('name')}</Text.S>
          <DetailValue>
            <Text.S numberOfLines={2}>{media.name}</Text.S>
          </DetailValue>
        </DetailRow>
        <DetailRow>
          <Text.S color={theme.colors.text.secondary}>{t('size')}</Text.S>
          <Text.S>{fileSize(media.size)}</Text.S>
        </DetailRow>
        {media.kind !== 'fallback' ? (
          <DetailRow>
            <Text.S color={theme.colors.text.secondary}>{t('type')}</Text.S>
            <DetailValue>
              <Text.S numberOfLines={2}>{type}</Text.S>
            </DetailValue>
          </DetailRow>
        ) : null}
      </CompactStack>
      <ActionRow>
        {!media.local && !Platform.isTV ? (
          <Button onPress={runDownload} loading={pending === 'download'} disabled={Boolean(pending)}>
            <Icon.Download size={18} aria-hidden />
            {t('download')}
          </Button>
        ) : null}
        {Platform.OS !== 'web' && !Platform.isTV ? (
          <Button variant="secondary" onPress={shareNative} loading={pending === 'share'} disabled={Boolean(pending)}>
            <Icon.Share size={18} aria-hidden />
            {t('viewer.openWith')}
          </Button>
        ) : null}
      </ActionRow>
    </ViewerCard>
  );
}

function ImageRenderer({ media }: { media: ResolvedMedia }) {
  const { t } = useTranslation();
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
        <FileActions media={media} reason={t('viewer.imageFailed')} />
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
          <ActivityIndicator size="large" />
        </ImageLoader>
      ) : null}
    </ImageTarget>
  );
}

function PlaybackRenderer({
  media,
  audio,
  slideshowActive,
  onPlaybackEnd,
}: {
  media: ResolvedMedia;
  audio: boolean;
  slideshowActive: boolean;
  onPlaybackEnd: () => void;
}) {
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

  useEventListener(player, 'playToEnd', () => {
    if (slideshowActive) onPlaybackEnd();
  });

  useEffect(() => {
    if (slideshowActive) player.play();
    else player.pause();
  }, [player, slideshowActive]);

  if (playback.status === 'error') {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.playbackFailed')} />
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
  if (text.isLoading) {
    return (
      <Centered>
        <LoadingState label={t('loading')} style={{ maxWidth: 520 }} />
      </Centered>
    );
  }
  if (text.isError) {
    return (
      <Centered>
        <FileActions media={media} reason={t('viewer.textFailed')} />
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
        <FileActions media={media} reason={t('viewer.pdf')} />
      </Centered>
    );
  }
  return <iframe title={media.name} src={media.uri} style={{ width: '100%', height: '100%', border: 0 }} />;
}

type ResolvedMediaResult = ReturnType<typeof useResolvedMedia>;

function ViewerContent({
  resolved,
  slideshowActive,
  onPlaybackEnd,
}: {
  resolved: ResolvedMediaResult;
  slideshowActive: boolean;
  onPlaybackEnd: () => void;
}) {
  const { t } = useTranslation();
  const { data: media, isLoading, isError, refetch, serverUnavailable } = resolved;

  if (serverUnavailable) {
    return (
      <Centered>
        <ViewerMessage title={t('viewer.unavailable')} message={t('viewer.noServer')} />
      </Centered>
    );
  }
  if (isLoading) {
    return (
      <Centered>
        <LoadingState label={t('loading')} style={{ maxWidth: 520 }} />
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
      return (
        <PlaybackRenderer media={media} audio={false} slideshowActive={slideshowActive} onPlaybackEnd={onPlaybackEnd} />
      );
    case 'audio':
      return <PlaybackRenderer media={media} audio slideshowActive={slideshowActive} onPlaybackEnd={onPlaybackEnd} />;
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

function ViewerPage({
  source,
  slideshowActive,
  onPlaybackEnd,
}: {
  source: MediaViewerSource;
  slideshowActive: boolean;
  onPlaybackEnd: () => void;
}) {
  const resolved = useResolvedMedia(source);
  return <ViewerContent resolved={resolved} slideshowActive={slideshowActive} onPlaybackEnd={onPlaybackEnd} />;
}

function ViewerPager({
  items,
  index,
  onIndexChange,
  onSwipePastEnd,
  onImagePress,
  interactive,
  animated,
  imageActive,
  slideshowActive,
  onPlaybackEnd,
}: {
  items: MediaViewerSource[];
  index: number;
  onIndexChange: (index: number) => void;
  onSwipePastEnd?: () => void;
  onImagePress: () => void;
  interactive: boolean;
  animated: boolean;
  imageActive: boolean;
  slideshowActive: boolean;
  onPlaybackEnd: () => void;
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
        .enabled(interactive && (items.length > 1 || !!onSwipePastEnd) && width > 0)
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
          } else if (event.translationX < -threshold || event.velocityX < -650) {
            if (hasNext) nextIndex = index + 1;
            else if (onSwipePastEnd) scheduleOnRN(onSwipePastEnd);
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
    [commitIndex, gestureStart, hasNext, hasPrevious, index, interactive, items.length, onSwipePastEnd, position, width]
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
            <ViewerPage
              source={item}
              slideshowActive={slideshowActive && itemIndex === index}
              onPlaybackEnd={onPlaybackEnd}
            />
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

type MediaViewerShellHandle = {
  requestClose: () => void;
};

type TvRemoteEvent = Parameters<Parameters<typeof useTVEventHandler>[0]>[0];

function TvEventBridge({ onEvent }: { onEvent: (event: TvRemoteEvent) => void }) {
  useTVEventHandler(onEvent);
  return null;
}

const MediaViewerShell = forwardRef<
  MediaViewerShellHandle,
  Omit<MediaViewerProps, 'items' | 'index'> & {
    items: MediaViewerSource[];
    index: number;
    presentation: 'screen' | 'modal';
  }
>(function MediaViewerShell({ items, index, onIndexChange, onLoadMore, onClose, presentation }, ref) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const source = items[index];
  const currentKey = source ? mediaViewerSourceKey(source) : '';
  const resolved = useResolvedMedia(source);
  const media = resolved.data;
  const [controlsVisible, setControlsVisible] = useState(true);
  const [controlsFocused, setControlsFocused] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [slideshowActive, setSlideshowActive] = useState(false);
  const [waitingForNext, setWaitingForNext] = useState<string | null>(null);
  const [slideshowDuration] = useState(getSlideshowDurationSeconds);
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const mobile = Platform.OS !== 'web' || width < theme.breakpointNumbers.sm;
  const slideshowAvailable = presentation === 'modal' && (Platform.isTV || (Platform.OS === 'web' && !mobile));
  const navigationVisible = items.length > 1 || !!onLoadMore;
  const canWrap = slideshowActive && !onLoadMore && items.length > 1;
  const canPrevious = hasPrevious || canWrap;
  const canNext = hasNext || !!onLoadMore || canWrap;
  const title =
    media?.name ??
    (source.kind === 'device-media'
      ? source.name
      : source.kind === 'file'
        ? source.fileUri.split('/').pop() || source.fileUri
        : t('nav.viewer'));

  const exitFullscreen = useCallback(() => {
    if (Platform.OS !== 'web' || !document.fullscreenElement) return;
    void document.exitFullscreen().catch((error) => console.error('Failed to exit viewer fullscreen', error));
  }, []);

  const stopSlideshow = useCallback(() => {
    setSlideshowActive(false);
    setWaitingForNext(null);
    exitFullscreen();
  }, [exitFullscreen]);

  const startSlideshow = useCallback(() => {
    if (!slideshowAvailable) return;
    setSlideshowActive(true);
    setControlsVisible(false);
    setControlsFocused(false);
    if (Platform.OS === 'web' && !document.fullscreenElement) {
      void document.documentElement
        .requestFullscreen()
        .catch((error) => console.error('Failed to enter viewer fullscreen', error));
    }
  }, [slideshowAvailable]);

  const closeViewer = useCallback(() => {
    stopSlideshow();
    onClose?.();
  }, [onClose, stopSlideshow]);

  const navigate = useCallback(
    (direction: -1 | 1) => {
      if (direction === 1 && !hasNext && onLoadMore) {
        setWaitingForNext(currentKey);
        onLoadMore();
        return;
      }
      setWaitingForNext(null);
      const nextIndex = canWrap ? getSlideshowAdvanceIndex(index, items.length, direction) : index + direction;
      if (nextIndex < 0 || nextIndex >= items.length || nextIndex === index) return;
      onIndexChange(nextIndex);
    },
    [canWrap, currentKey, hasNext, index, items.length, onIndexChange, onLoadMore]
  );

  const goNext = useCallback(() => navigate(1), [navigate]);
  const advanceSlideshow = useEffectEvent(goNext);

  // A swipe, remote press or playback end can beat the next gallery page.
  useEffect(() => {
    if (!waitingForNext) return;
    if (waitingForNext !== currentKey) setWaitingForNext(null);
    else if (hasNext || !onLoadMore) goNext();
  }, [currentKey, goNext, hasNext, onLoadMore, waitingForNext]);

  const handleEscapeOrBack = useCallback(() => {
    if (infoOpen) {
      setInfoOpen(false);
      return true;
    }
    if ((Platform.OS === 'web' || Platform.isTV) && (!controlsVisible || slideshowActive)) {
      setControlsVisible(true);
      setControlsFocused(false);
      stopSlideshow();
      return true;
    }
    if (onClose) {
      closeViewer();
      return true;
    }
    return false;
  }, [closeViewer, controlsVisible, infoOpen, onClose, slideshowActive, stopSlideshow]);

  const toggleControls = useCallback(() => setControlsVisible((visible) => !visible), []);

  const handleTvEvent = useCallback(
    (event: TvRemoteEvent) => {
      const action = getTvViewerAction(event, controlsFocused, Platform.OS, media?.kind === 'image');
      if (!action) return;
      if (action === 'toggle-controls') {
        toggleControls();
      } else if (action === 'focus-controls') {
        setControlsVisible(true);
        setControlsFocused(true);
      } else if (action === 'focus-content') {
        setControlsFocused(false);
      } else if (action === 'previous' && canPrevious) {
        navigate(-1);
      } else if (action === 'next' && canNext) {
        navigate(1);
      }
    },
    [canNext, canPrevious, controlsFocused, media?.kind, navigate, toggleControls]
  );

  useImperativeHandle(ref, () => ({
    requestClose: () => {
      handleEscapeOrBack();
    },
  }));

  useEffect(() => {
    setInfoOpen(false);
  }, [currentKey]);

  useEffect(() => {
    if (!slideshowActive || waitingForNext || !media || media.kind === 'video' || media.kind === 'audio') return;
    const timer = setTimeout(advanceSlideshow, slideshowDuration * 1000);
    return () => clearTimeout(timer);
  }, [currentKey, media, slideshowActive, slideshowDuration, waitingForNext]);

  useEffect(() => {
    if (Platform.OS === 'web' || !slideshowActive) return;
    void activateKeepAwakeAsync('SpaceSiloSlideshow').catch((error) =>
      console.error('Failed to keep the screen awake during slideshow', error)
    );
    return () => {
      void deactivateKeepAwake('SpaceSiloSlideshow').catch((error) =>
        console.error('Failed to release the slideshow keep-awake lock', error)
      );
    };
  }, [slideshowActive]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const handleFullscreenChange = () => {
      if (document.fullscreenElement) return;
      setSlideshowActive(false);
      setWaitingForNext(null);
      setControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleEscapeOrBack();
        return;
      }
      if (!controlsVisible && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') setControlsVisible(true);
      if (infoOpen) return;
      if (event.key === 'ArrowLeft' && canPrevious) {
        event.preventDefault();
        navigate(-1);
      } else if (event.key === 'ArrowRight' && canNext) {
        event.preventDefault();
        navigate(1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canNext, canPrevious, controlsVisible, handleEscapeOrBack, infoOpen, navigate]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleEscapeOrBack);
    return () => subscription.remove();
  }, [handleEscapeOrBack]);

  const bottomControls =
    controlsVisible && (navigationVisible || slideshowAvailable) ? (
      <BottomControls
        key={controlsFocused ? 'controls-focused' : 'controls-display'}
        pointerEvents="box-none"
        style={{
          paddingBottom: insets.bottom + Number.parseFloat(theme.spacing[400]),
          paddingRight: insets.right + Number.parseFloat(theme.spacing[400]),
        }}
      >
        {navigationVisible ? (
          <Button
            isIcon
            variant="tertiary"
            size="small"
            style={[!canPrevious && { opacity: 0.5 }]}
            disabled={!canPrevious}
            focusable={Platform.isTV ? controlsFocused : undefined}
            onPress={() => navigate(-1)}
            accessibilityLabel={t('viewer.previous')}
            hasTVPreferredFocus={Platform.isTV && controlsFocused && canPrevious}
          >
            <Icon.ChevronLeft size={24} aria-hidden />
          </Button>
        ) : null}
        {navigationVisible ? (
          <Button
            isIcon
            variant="tertiary"
            size="small"
            style={[!canNext && { opacity: 0.5 }]}
            disabled={!canNext}
            focusable={Platform.isTV ? controlsFocused : undefined}
            onPress={() => navigate(1)}
            accessibilityLabel={t('viewer.next')}
            hasTVPreferredFocus={Platform.isTV && controlsFocused && !canPrevious && canNext}
          >
            <Icon.ChevronRight size={24} aria-hidden />
          </Button>
        ) : null}
        {slideshowAvailable ? (
          <Button
            isIcon
            variant="tertiary"
            size="small"
            focusable={Platform.isTV ? controlsFocused : undefined}
            onPress={slideshowActive ? stopSlideshow : startSlideshow}
            accessibilityLabel={t(slideshowActive ? 'viewer.pause' : 'viewer.play')}
            accessibilityState={{ selected: slideshowActive }}
            hasTVPreferredFocus={Platform.isTV && controlsFocused && !canPrevious && !canNext}
          >
            {slideshowActive ? <Icon.Pause size={22} aria-hidden /> : <Icon.Play size={22} aria-hidden />}
          </Button>
        ) : null}
      </BottomControls>
    ) : null;

  const content = (
    <Root>
      {Platform.isTV ? <TvEventBridge onEvent={handleTvEvent} /> : null}
      {controlsVisible ? (
        <TopControls
          style={
            presentation === 'modal' ? { paddingTop: insets.top + Number.parseFloat(theme.spacing[200]) } : undefined
          }
        >
          <NavigationLabel pointerEvents="none">
            <Text.S numberOfLines={1}>{title}</Text.S>
          </NavigationLabel>
          {!Platform.isTV ? (
            <ControlButtons>
              <Button
                isIcon
                variant="tertiary"
                size="small"
                onPress={() => {
                  stopSlideshow();
                  setInfoOpen(true);
                }}
                accessibilityLabel={t('viewer.info')}
                accessibilityState={{ expanded: infoOpen }}
              >
                <Icon.Info size={18} aria-hidden />
              </Button>
              {onClose ? (
                <Button
                  isIcon
                  variant="tertiary"
                  size="small"
                  onPress={closeViewer}
                  accessibilityLabel={t('viewer.close')}
                >
                  <Icon.X size={18} aria-hidden />
                </Button>
              ) : null}
            </ControlButtons>
          ) : null}
        </TopControls>
      ) : null}

      <ViewerStage>
        <ViewerPager
          items={items}
          index={index}
          onIndexChange={onIndexChange}
          onSwipePastEnd={!hasNext && onLoadMore ? goNext : undefined}
          onImagePress={toggleControls}
          interactive={mobile && !Platform.isTV && !infoOpen}
          animated
          imageActive={media?.kind === 'image' && !infoOpen}
          slideshowActive={slideshowActive}
          onPlaybackEnd={goNext}
        />
      </ViewerStage>

      {Platform.isTV ? (
        <TVFocusGuideView
          key={controlsFocused ? 'tv-controls' : 'tv-content'}
          autoFocus
          trapFocusUp
          trapFocusDown
          trapFocusLeft
          trapFocusRight
          pointerEvents="box-none"
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
        >
          {!controlsFocused ? (
            <TvContentFocusTarget focusable hasTVPreferredFocus accessible={false} pointerEvents="none" aria-hidden />
          ) : null}
          {bottomControls}
        </TVFocusGuideView>
      ) : (
        bottomControls
      )}

      <SideDrawer
        accessibilityLabel={source.kind === 'file' ? t('files.info.title') : t('details')}
        open={infoOpen}
        side="right"
        mode="overlay"
        width={Math.min(width, 480)}
        onClose={() => setInfoOpen(false)}
        panel={<MediaViewerInfo key={currentKey} source={source} onClose={() => setInfoOpen(false)} />}
      />
    </Root>
  );

  return content;
});

export function MediaViewer({
  items,
  index,
  onClose,
  onIndexChange,
  onLoadMore,
  presentation = 'screen',
}: MediaViewerProps) {
  const shellRef = useRef<MediaViewerShellHandle>(null);
  const activeIndex = index !== null && index >= 0 && index < items.length ? index : null;
  if (activeIndex === null) return null;

  const content = (
    <MediaViewerShell
      ref={shellRef}
      items={items}
      index={activeIndex}
      onIndexChange={onIndexChange}
      onLoadMore={onLoadMore}
      onClose={onClose}
      presentation={presentation}
    />
  );

  return presentation === 'modal' ? (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => shellRef.current?.requestClose()}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>{content}</GestureHandlerRootView>
    </Modal>
  ) : (
    content
  );
}
