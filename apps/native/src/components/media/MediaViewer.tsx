import { isTV, TVRemote, type TVKey } from '@/tv';
import { ActionRow, CompactStack, Row } from '../layout';
import { MarkdownContent } from '@/components/MarkdownContent';
import { resolveDeviceMediaItemDetails, type DeviceMediaItem } from '@/lib/device-media-library';
import { PhoneImage, phoneImageKey, useThumbnailSource } from '../gallery/GalleryImage';
import type { GalleryPhotoItem } from '../gallery/GalleryBrowserGrid';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize, findAccountServer, formatDuration } from '@/utils/common';
import { getSlideshowAdvanceIndex, getTvViewerAction } from '@/utils/viewer-slideshow';
import { getSlideshowDurationSeconds } from '@/utils/viewer-slideshow-settings';
import {
  getFileMimeType,
  fileBasename,
  fileExtensionLabel,
  getViewerFileKind,
  type ViewerFileKind,
} from '@repo/shared/common';
import {
  Button,
  FullScreenModal,
  TVFocusGroup,
  preferredTVFocus,
  Icon,
  IconButton,
  Loader,
  SideDrawer,
  Text,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { fileDownload, type ViewerFile } from '../../hooks/useDownload';
import { ViewerFileActions } from './ViewerFileActions';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useEvent, useEventListener } from 'expo';
import { Image, type ImageRef } from 'expo-image';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { VideoView, useVideoPlayer, type VideoPlayer } from 'expo-video';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Platform, Pressable, useWindowDimensions } from 'react-native';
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
import { ShowOriginalsSwitch, useShowOriginals } from './ShowOriginalsSwitch';
import { fileLookup, mediaViewerServer, mediaViewerSourceKey, type MediaViewerSource } from './MediaViewer.types';
import { PhotoZoomContext, requireSingleTouch, usePhotoPreview, usePhotoZoom } from './usePhotoZoom';

const MAX_TEXT_PREVIEW_SIZE = 2 * 1024 * 1024;
const VIEWER_QUERY_STALE_TIME = 5 * 60 * 1000;

type ResolvedMedia = ViewerFile & {
  uri: string;
  getHeaders: () => Record<string, string>;
  key: string;
  kind: ViewerFileKind;
  serverId: string;
  size: number;
  previewUri?: string;
  gallery?: GalleryPhotoItem;
  device?: DeviceMediaItem;
  backup?: { uri: string; previewUri: string; authorization: string };
  readText: () => Promise<string>;
};

type PagerProps = {
  items: MediaViewerSource[];
  index: number;
  onIndexChange: (index: number) => void;
};

type MediaViewerProps = PagerProps & {
  onLoadMore?: () => void;
  onClose: () => void;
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
  padding: ${theme.spacing[200]} ${isTV() ? theme.spacing[800] : theme.spacing[400]};
`;

const NavigationLabel = styled.View`
  min-width: 0;
  flex-shrink: 1;
  background-color: ${theme.baseColors.base.black80};
  border-radius: ${theme.radius[200]};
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
  ${Platform.OS === 'web' ? 'width: 1px; height: 1px; outline: none;' : 'inset: 0;'}
`;

const TvPlayBadge = styled.View`
  background-color: ${theme.baseColors.base.black80};
  border-radius: 48px;
  padding: ${theme.spacing[600]};
`;

const TvTime = styled.View`
  position: absolute;
  left: ${theme.spacing[800]};
  bottom: ${theme.spacing[600]};
  border-radius: ${theme.radius[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  background-color: ${theme.baseColors.base.black80};
`;

const Centered = styled.View`
  flex: 1;
  width: 100%;
  align-items: center;
  justify-content: center;
  padding: ${theme.spacing[400]};
`;

const PagerPage = styled.View`
  position: absolute;
  top: 0;
  bottom: 0;
  overflow: hidden;
`;

const PagerViewport = styled.View`
  flex: 1;
  width: 100%;
  overflow: hidden;
`;

const ViewerCard = styled.View`
  width: 100%;
  max-width: 520px;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border-radius: ${theme.radius[300]};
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

const deviceFile = (uri: string) => ({
  serverId: 'device',
  uri,
  localUri: uri,
  getHeaders: () => ({}),
  download: () => fetch(uri),
  readText: async () => (await fetch(uri)).text(),
});

const mediaRequest = (source: MediaViewerSource, servers: ServerConnectionWithClient[], neighbor: boolean) => {
  const gallery = source.kind === 'media' && !source.fileId ? source.gallery : undefined;
  const server = mediaViewerServer(source, servers);
  const key = mediaViewerSourceKey(source);
  const device = source.kind === 'device-media' ? source.deviceItem : gallery?.deviceItem;
  const localImage = device?.uri && device.type !== 'video' ? device : undefined;
  let summary: ResolvedMedia | undefined;
  if (source.kind === 'device-media' && localImage?.uri) {
    const { backup } = source;
    const { filename: name, size, uri } = localImage;
    const target = backup && findAccountServer(servers, backup);
    const authorization = target?.client.getAuthHeaders().Authorization;
    summary = {
      key,
      kind: 'image',
      name,
      size: size ?? 0,
      mimeType: getFileMimeType(name),
      ...deviceFile(uri),
      resolveLocalUri: async () => (await resolveDeviceMediaItemDetails(localImage)).uri,
      device: localImage,
      backup:
        !neighbor && target && backup && authorization
          ? {
              uri: target.client.photo.fileUrl(backup.mediaId),
              previewUri: target.client.photo.previewUrl(backup.mediaId),
              authorization,
            }
          : undefined,
    };
  } else if (server && gallery && gallery.name) {
    const { id, name, baseUrl, imagePath, previewPath } = gallery;
    const mimeType = getFileMimeType(name);
    const kind = localImage
      ? 'image'
      : getViewerFileKind(name, mimeType, {
          previewAvailable: gallery.displayable && previewPath !== imagePath,
        });
    if (kind === 'image' || kind === 'video' || kind === 'fallback') {
      const uri = baseUrl + imagePath;
      const previewUri = gallery.displayable && !gallery.thumbnailPending ? baseUrl + previewPath : uri;
      const authorization = server.client.getAuthHeaders().Authorization;
      summary = {
        key,
        kind,
        name,
        mimeType,
        serverId: server.id,
        size: 0,
        uri,
        previewUri,
        gallery,
        device: localImage,
        localUri: localImage?.uri ?? undefined,
        resolveLocalUri: localImage ? async () => (await resolveDeviceMediaItemDetails(localImage)).uri : undefined,
        backup: !neighbor && localImage && authorization ? { uri, previewUri, authorization } : undefined,
        getHeaders: () => server.client.getAuthHeaders(),
        download: () => server.client.photo.download(id),
        readText: () => server.client.photo.downloadText(id),
      };
    }
  }

  // Keep the poster on a neighboring page without requesting a token or creating a player.
  if (neighbor && server && gallery && summary?.kind !== 'image') return { poster: gallery };
  const direct = Platform.OS === 'web' && summary?.kind === 'video' ? undefined : summary;
  const serverUnavailable = source.kind !== 'device-media' && !server;
  if (direct || serverUnavailable) return { direct, serverUnavailable };
  const query = {
    queryKey:
      source.kind === 'device-media'
        ? ['viewer-device', source.deviceItem.id, source.deviceItem.uri]
        : source.kind === 'file'
          ? ['viewer-file', source.serverId, server?.client.account?.id, source.shelfId, source.fileUri, source.trashId]
          : [
              'viewer-media',
              source.serverId,
              server?.client.account?.id,
              source.mediaId,
              source.fileId,
              gallery?.version,
            ],
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ResolvedMedia> => {
      if (source.kind === 'device-media') {
        const deviceItem = await resolveDeviceMediaItemDetails(source.deviceItem);
        const uri = deviceItem.uri ?? source.deviceItem.uri ?? '';
        const name = deviceItem.filename || source.deviceItem.filename;
        const mimeType = getFileMimeType(name);
        return {
          key,
          kind: getViewerFileKind(name, mimeType),
          name,
          size: deviceItem.size ?? source.deviceItem.size ?? 0,
          mimeType,
          ...deviceFile(uri),
        };
      }

      if (!server) throw new Error(`Server connection ${source.serverId} not found`);

      // HTML video cannot attach our auth header. It only needs a scoped token.
      if (summary && source.kind === 'media') {
        const { token } = await server.client.photo.viewerToken(source.mediaId);
        return { ...summary, uri: server.client.photo.fileUrl(source.mediaId, token) };
      }

      if (source.kind === 'file') {
        const file = fileLookup(source);
        const metadata = await server.client.files.viewer(file, signal);
        const download = fileDownload(server.client, file, metadata);
        return {
          key,
          kind: getViewerFileKind(download.name, download.mimeType),
          ...download,
          serverId: source.serverId,
          size: metadata.size ?? 0,
          uri: server.client.files.downloadUrl(file, metadata.token),
          getHeaders: () => server.client.getAuthHeaders(),
          readText: () => server.client.files.downloadText(file),
        };
      }

      const metadata = await server.client.photo.info(source.mediaId, signal);
      const file = source.fileId
        ? metadata.files.find((item) => item.id === source.fileId && item.available)
        : (metadata.files.find((item) => item.isMain) ?? metadata.files[0]);
      if (!file) throw new Error(`Media ${source.mediaId} has no files`);
      const mimeType = file.mimeType ?? getFileMimeType(file.originalName);
      const revision = file.isMain && file.displayable && !source.fileId ? metadata.previewRevision : undefined;
      const kind = getViewerFileKind(file.originalName, mimeType, { previewAvailable: revision !== undefined });
      const viewerToken =
        Platform.OS === 'web'
          ? (await server.client.photo.viewerToken(source.mediaId, source.fileId)).token
          : undefined;
      return {
        key,
        kind,
        name: file.originalName,
        serverId: source.serverId,
        size: file.size,
        mimeType,
        uri: server.client.photo.fileUrl(source.mediaId, viewerToken, source.fileId),
        previewUri:
          kind === 'image' && revision !== undefined
            ? server.client.photo.previewUrl(source.mediaId, revision, viewerToken)
            : undefined,
        getHeaders: () => server.client.getAuthHeaders(),
        download: () => server.client.photo.download(source.mediaId, source.fileId),
        readText: () => server.client.photo.downloadText(source.mediaId, source.fileId),
      };
    },
    networkMode: 'always' as const,
    staleTime: VIEWER_QUERY_STALE_TIME,
  };
  return { query };
};

const useResolvedMedia = (sources: MediaViewerSource[], neighbor = false) => {
  const { servers } = useServerContext();
  const requests = sources.map((source) => mediaRequest(source, servers, neighbor));
  const results = useQueries({ queries: requests.flatMap(({ query }) => (query ? [query] : [])) });
  let next = 0;
  return requests.map(({ direct, query, serverUnavailable, poster }) => {
    const result = query ? results[next++] : undefined;
    return {
      data: direct ?? result?.data,
      isLoading: result?.isLoading,
      isError: result?.isError,
      refetch: result?.refetch,
      serverUnavailable,
      poster,
    };
  });
};

function ViewerMessage({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  return (
    <ViewerCard>
      <Row>
        <Icon.TriangleExclamationPoint color={colors.error.default} size={24} aria-hidden />
        <Text.H3>{t('viewer.unavailable')}</Text.H3>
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

function FileFallback({ media, reason }: { media: ResolvedMedia; reason: string }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const extension = fileExtensionLabel(media.name);
  const type = media.mimeType || extension || '-';

  return (
    <Centered>
      <ViewerCard>
        <Row>
          <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
          <Text.H3 numberOfLines={2} style={{ flex: 1 }}>
            {media.name}
          </Text.H3>
        </Row>
        <Text color={theme.colors.text.secondary}>{reason}</Text>
        <CompactStack>
          <DetailRow>
            <Text.S color={theme.colors.text.secondary}>{t('name')}</Text.S>
            <DetailValue>
              <Text.S numberOfLines={2}>{media.name}</Text.S>
            </DetailValue>
          </DetailRow>
          {!media.gallery && (
            <DetailRow>
              <Text.S color={theme.colors.text.secondary}>{t('size')}</Text.S>
              <Text.S>{fileSize(media.size)}</Text.S>
            </DetailRow>
          )}
          {media.kind !== 'fallback' ? (
            <DetailRow>
              <Text.S color={theme.colors.text.secondary}>{t('type')}</Text.S>
              <DetailValue>
                <Text.S numberOfLines={2}>{type}</Text.S>
              </DetailValue>
            </DetailRow>
          ) : null}
        </CompactStack>
        <ViewerFileActions media={media} />
      </ViewerCard>
    </Centered>
  );
}

function ViewerLoader() {
  const { t } = useTranslation();
  return (
    <Loader
      block
      accessibilityLabel={t('loading')}
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, bottom: 0 }}
    />
  );
}

// Expo web puts accessibilityLabel in <img alt>. Label the wrapper instead so the
// browser can't paint a second filename while the incoming image loads.
const viewerImageLabel = (name: string) =>
  Platform.OS === 'web'
    ? { role: 'img' as const, 'aria-label': name, accessibilityLabel: '' }
    : { accessibilityLabel: name };

function ViewerPlaceholder({ cacheKey, thumbHash }: { cacheKey?: string; thumbHash?: string }) {
  const [tile, setTile] = useState<ImageRef>();
  useEffect(() => {
    // Expo's cache-only read is native. A remote source here would fetch the grid tile again on web.
    if (Platform.OS === 'web' || !cacheKey) return;
    let active = true;
    void Image.readFromCacheAsync(cacheKey)
      .then((image) => {
        if (active && image) setTile(image);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cacheKey]);
  if (!tile && !thumbHash) return null;
  return (
    <Image
      source={tile ?? { thumbhash: thumbHash }}
      contentFit="contain"
      loading="eager"
      transition={0}
      style={{ position: 'absolute', width: '100%', height: '100%' }}
    />
  );
}

// The server converts formats such as RAW that the viewer cannot open directly.
const needsConvertedPreview = (media: ResolvedMedia) => getViewerFileKind(media.name, media.mimeType) !== 'image';

function GalleryImageRenderer({
  media,
  uri,
  showOriginals,
  loadPreview,
  onPreviewDisplay,
}: {
  media: ResolvedMedia;
  uri: string;
  showOriginals: boolean;
  loadPreview: boolean;
  onPreviewDisplay?: (key: string) => void;
}) {
  const { t } = useTranslation();
  const photo = usePhotoPreview();
  const { device, gallery, backup } = media;
  const [localFailed, setLocalFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<string>();
  const [loaded, setLoaded] = useState<string>();
  const [displayed, setDisplayed] = useState<string>();
  const preview = useRef<Image>(null);
  const thumbnailKey = useThumbnailSource(gallery)?.cacheKey;
  const authorization = device ? backup?.authorization : media.getHeaders().Authorization;
  const original = showOriginals && uri === (backup ?? media).uri;
  const cacheKey =
    gallery && JSON.stringify(['preview', gallery.serverId, gallery.accountId, uri, gallery.contentVersion]);
  const source = useMemo(
    () => (uri && authorization ? { uri, cacheKey, headers: { Authorization: authorization } } : null),
    [uri, authorization, cacheKey]
  );
  const showRemote = !device || localFailed;
  const error = showRemote && (!source || failed === uri);
  const onDisplay = () => {
    // Keep an already downloaded neighbor mounted if we swipe away during decode.
    setLoaded(uri);
    // On web Expo fires onDisplay before paint. Keep the ThumbHash underneath
    // until the browser has decoded this image, even on a slow first frame.
    const image = preview.current?.nativeViewRef.current;
    if (Platform.OS === 'web' && image instanceof HTMLImageElement && image.decode) {
      void image.decode().then(
        () => {
          if (preview.current?.nativeViewRef.current === image) setDisplayed(uri);
        },
        () => {
          if (preview.current?.nativeViewRef.current === image) setFailed(uri);
        }
      );
    } else {
      setDisplayed(uri);
    }
  };
  useEffect(() => {
    if (displayed && displayed === uri) onPreviewDisplay?.(media.key);
  }, [displayed, uri, media.key, onPreviewDisplay]);
  return (
    <ViewerStage>
      <Animated.View style={[{ flex: 1 }, photo.style]} pointerEvents="none">
        {device && (
          <PhoneImage
            key={attempt}
            item={device}
            preview
            detail={!localFailed && (photo.detail || (showOriginals && loadPreview))}
            onSize={photo.onSize}
            onError={() => setLocalFailed(true)}
          />
        )}
        {showRemote && source && gallery && displayed !== uri && (
          <ViewerPlaceholder key={thumbnailKey} cacheKey={thumbnailKey} thumbHash={gallery.thumbHash} />
        )}
        {showRemote && source && !error && (loadPreview || loaded === uri) && (
          <Image
            key={cacheKey ?? uri}
            ref={preview}
            source={source}
            cachePolicy={gallery?.contentVersion ? 'memory-disk' : 'none'}
            contentFit="contain"
            allowDownscaling={!original}
            enforceEarlyResizing={!original}
            priority="high"
            loading="eager"
            transition={0}
            {...viewerImageLabel(media.name)}
            style={{ position: 'absolute', width: '100%', height: '100%' }}
            onLoad={photo.onLoad}
            onDisplay={onDisplay}
            onError={() => setFailed(uri)}
          />
        )}
      </Animated.View>
      {error && loadPreview && (
        <Centered style={{ position: 'absolute', inset: 0 }}>
          <ViewerMessage
            message={t('viewer.imageFailed')}
            onRetry={() => {
              setAttempt((value) => value + 1);
              setLocalFailed(false);
              setFailed(undefined);
            }}
          />
        </Centered>
      )}
    </ViewerStage>
  );
}

function ImageRenderer({ media, uri }: { media: ResolvedMedia; uri: string }) {
  const { t } = useTranslation();
  const photo = usePhotoPreview();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const authorization = Platform.OS === 'web' ? undefined : media.getHeaders().Authorization;
  const source = useMemo(
    () => ({
      uri,
      ...(authorization ? { headers: { Authorization: authorization } } : {}),
    }),
    [authorization, uri]
  );

  if (failed) return <FileFallback media={media} reason={t('viewer.imageFailed')} />;

  return (
    <ViewerStage>
      <Animated.View style={[{ flex: 1 }, photo.style]} pointerEvents="none">
        <Image
          source={source}
          cachePolicy="memory-disk"
          contentFit="contain"
          onLoad={photo.onLoad}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => setFailed(true)}
          {...viewerImageLabel(media.name)}
          style={{ width: '100%', height: '100%' }}
        />
      </Animated.View>
      {loading && <ViewerLoader />}
    </ViewerStage>
  );
}

function TvPlaybackTime({ player }: { player: VideoPlayer }) {
  const currentTime = useEvent(player, 'timeUpdate')?.currentTime ?? player.currentTime;
  return (
    <TvTime pointerEvents="none">
      <Text.S color={theme.colors.text.light}>
        {formatDuration(currentTime)} / {formatDuration(player.duration)}
      </Text.S>
    </TvTime>
  );
}

type TvPlayback = {
  playerRef: Ref<VideoPlayer>;
  webViewRef?: RefObject<VideoView | null>;
  playWebVideo?: () => void;
  playing: boolean;
  controlsVisible: boolean;
  onFailure: () => void;
};

type PlaybackProps = {
  slideshowActive: boolean;
  onPlaybackEnd: () => void;
  tv?: TvPlayback;
};

function PlaybackRenderer({ media, slideshowActive, onPlaybackEnd, tv }: PlaybackProps & { media: ResolvedMedia }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const audio = media.kind === 'audio';
  const headers = media.getHeaders();
  const player = useVideoPlayer(
    {
      uri: media.uri,
      ...(Platform.OS !== 'web' ? { headers } : {}),
      metadata: { title: media.name },
    },
    (instance) => {
      instance.loop = false;
      if (tv) instance.timeUpdateEventInterval = 0.5;
    }
  );
  // A local server can fail before the native event listener mounts. Read the
  // current status again after subscribing so that the viewer never waits on a missed error.
  const [status, setStatus] = useState(player.status);
  useEffect(() => {
    const subscription = player.addListener('statusChange', (event) => setStatus(event.status));
    setStatus(player.status);
    return () => subscription.remove();
  }, [player]);
  useImperativeHandle(tv?.playerRef, () => player, [player]);

  useEventListener(player, 'playToEnd', () => {
    if (tv || slideshowActive) onPlaybackEnd();
  });

  // Android may play the audio track even when it cannot decode any video.
  const failed =
    status === 'error' ||
    (tv &&
      Platform.OS === 'android' &&
      status === 'readyToPlay' &&
      !player.availableVideoTracks.some((track) => track.isSupported));
  const reportFailure = useEffectEvent(() => tv?.onFailure());
  useEffect(() => {
    if (failed) reportFailure();
  }, [failed]);
  const playing = slideshowActive || tv?.playing;
  const tvVideo = !!tv;
  const { webViewRef, playWebVideo } = tv ?? {};
  const waitingForVideo = tvVideo && Platform.OS === 'web' && status !== 'readyToPlay';
  useEffect(() => {
    if (playing && !failed) {
      if (webViewRef?.current?.nativeRef.current) {
        // Manual playback already started inside the pointer or remote event.
        if (slideshowActive) playWebVideo?.();
        return;
      }
      if (waitingForVideo) return;
      if (tvVideo && player.duration > 0 && player.currentTime >= player.duration) player.replay();
      else player.play();
    } else player.pause();
  }, [player, playing, failed, tvVideo, playWebVideo, webViewRef, slideshowActive, waitingForVideo]);

  if (failed) return <FileFallback media={media} reason={t('viewer.playbackFailed')} />;

  return (
    <PlayerShell $audio={audio}>
      {audio ? (
        <AudioDetails>
          <Icon.Music color={colors.text.light} size={42} aria-hidden />
          <Text.H3 color={theme.colors.text.light} center>
            {media.name}
          </Text.H3>
        </AudioDetails>
      ) : null}
      <VideoView
        ref={tv?.webViewRef}
        player={player}
        contentFit="contain"
        nativeControls={!tv}
        fullscreenOptions={{ enable: !tv }}
        style={{ width: '100%', height: audio ? 96 : '100%' }}
      />
      {tv?.controlsVisible && <TvPlaybackTime player={player} />}
    </PlayerShell>
  );
}

function TextRenderer({ media }: { media: ResolvedMedia }) {
  const { t } = useTranslation();
  const text = useQuery({
    queryKey: ['viewer-text', media.serverId, media.key],
    queryFn: media.readText,
    enabled: media.size <= MAX_TEXT_PREVIEW_SIZE,
  });

  if (media.size > MAX_TEXT_PREVIEW_SIZE) return <FileFallback media={media} reason={t('viewer.textTooLarge')} />;
  if (text.isLoading) return <ViewerLoader />;
  if (text.isError) return <FileFallback media={media} reason={t('viewer.textFailed')} />;

  return (
    <TextScroll>
      <TextPage>
        {media.kind === 'markdown' ? (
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

type ResolvedMediaResult = ReturnType<typeof useResolvedMedia>[number];

function ViewerContent({
  resolved,
  loadPreview = true,
  onPreviewDisplay,
  ...playback
}: PlaybackProps & {
  resolved: ResolvedMediaResult;
  loadPreview?: boolean;
  onPreviewDisplay?: (key: string) => void;
}) {
  const { t } = useTranslation();
  const { data: media, isLoading, isError, refetch, serverUnavailable } = resolved;
  const showOriginals = useShowOriginals();

  if (resolved.poster) return <ViewerPlaceholder thumbHash={resolved.poster.thumbHash} />;
  if (isLoading) return <ViewerLoader />;
  if (serverUnavailable || isError || !media) {
    return (
      <Centered>
        <ViewerMessage
          message={t(serverUnavailable ? 'viewer.noServer' : 'viewer.loadFailed')}
          onRetry={refetch && (() => void refetch())}
        />
      </Centered>
    );
  }

  switch (media.kind) {
    case 'image': {
      const image = media.backup ?? media;
      const uri = showOriginals && !needsConvertedPreview(media) ? image.uri : (image.previewUri ?? image.uri);
      return media.device || media.gallery ? (
        <GalleryImageRenderer
          key={media.device ? phoneImageKey(media.device) : JSON.stringify([media.gallery?.contentVersion, uri])}
          media={media}
          uri={uri}
          showOriginals={showOriginals}
          loadPreview={loadPreview}
          onPreviewDisplay={onPreviewDisplay}
        />
      ) : (
        <ImageRenderer key={uri} media={media} uri={uri} />
      );
    }
    case 'video':
    case 'audio':
      return <PlaybackRenderer media={media} {...playback} tv={media.kind === 'video' ? playback.tv : undefined} />;
    case 'pdf':
      return Platform.OS === 'web' ? (
        <iframe title={media.name} src={media.uri} style={{ width: '100%', height: '100%', border: 0 }} />
      ) : (
        <FileFallback media={media} reason={t('viewer.pdf')} />
      );
    case 'markdown':
    case 'text':
      return <TextRenderer media={media} />;
    default:
      return <FileFallback media={media} reason={t('viewer.unsupported')} />;
  }
}

function ViewerPager({
  items,
  index,
  resolved,
  onIndexChange,
  onSwipePastEnd,
  onImagePress,
  interactive,
  imageActive,
  slideshowActive,
  onPlaybackEnd,
}: PagerProps &
  Omit<PlaybackProps, 'tv'> & {
    resolved: ResolvedMediaResult;
    onSwipePastEnd?: () => void;
    onImagePress: () => void;
    interactive: boolean;
    imageActive: boolean;
  }) {
  const window = useWindowDimensions();
  const [{ width, height }, setViewport] = useState({ width: window.width, height: window.height });
  const position = useSharedValue(index);
  const gestureStart = useSharedValue(index);
  const targetIndexRef = useRef(index);
  const activeKey = mediaViewerSourceKey(items[index]);
  const { stage, enabled, pinch, pan, taps, photo } = usePhotoZoom(
    activeKey,
    imageActive,
    slideshowActive,
    { width, height },
    onImagePress
  );
  const previousKey = useRef(activeKey);
  const local = activeKey.startsWith('device:');
  const [warm, setWarm] = useState('');
  const [displayedSlide, setDisplayedSlide] = useState('');
  const [direction, setDirection] = useState(0);
  // Cross to React only when a different photo comes into view, not on every frame.
  const swipeDirection = useSharedValue(0);
  const requestDirection = useCallback(
    (next: number) => {
      'worklet';
      if (swipeDirection.value === next) return;
      swipeDirection.value = next;
      scheduleOnRN(setDirection, next);
    },
    [swipeDirection]
  );
  useEffect(() => {
    if (!local) return;
    // Let the tapped photo start decoding before either neighbor.
    const timer = setTimeout(() => setWarm(activeKey), 200);
    return () => clearTimeout(timer);
  }, [activeKey, local]);
  const onIndexChangeRef = useRef(onIndexChange);
  onIndexChangeRef.current = onIndexChange;

  const commitIndex = useCallback((nextIndex: number) => {
    targetIndexRef.current = nextIndex;
    setDirection(0);
    onIndexChangeRef.current(nextIndex);
  }, []);

  useLayoutEffect(() => {
    // A server insertion can move the open photo without a navigation gesture.
    const samePhoto = previousKey.current === activeKey;
    previousKey.current = activeKey;
    const targetIndex = Math.max(0, Math.min(index, items.length - 1));
    if (targetIndex === targetIndexRef.current) return;

    const previousIndex = targetIndexRef.current;
    targetIndexRef.current = targetIndex;
    const step = targetIndex - previousIndex;
    cancelAnimation(position);
    if (samePhoto || Math.abs(step) !== 1 || width <= 0) {
      position.value = targetIndex;
      return;
    }

    position.value = withTiming(targetIndex, { duration: 220, easing: Easing.out(Easing.cubic) });
  }, [activeKey, index, items.length, position, width]);

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -position.value * width }],
  }));
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .enabled(interactive && !photo.zoomed && (items.length > 1 || !!onSwipePastEnd) && width > 0)
        .maxPointers(1)
        .onTouchesDown(requireSingleTouch)
        .activeOffsetX([-12, 12])
        .failOffsetY([-24, 24])
        .onStart((event) => {
          cancelAnimation(position);
          gestureStart.value = position.value;
          requestDirection(-Math.sign(event.translationX));
        })
        .onUpdate((event) => {
          let nextOffset = event.translationX;
          if (Math.abs(nextOffset) > 12) requestDirection(-Math.sign(nextOffset));
          if (!hasPrevious && nextOffset > 0) nextOffset = Math.min(nextOffset * 0.2, width * 0.12);
          if (!hasNext && nextOffset < 0) nextOffset = Math.max(nextOffset * 0.2, -width * 0.12);
          position.value = gestureStart.value - nextOffset / width;
        })
        .onEnd((event, success) => {
          // A second finger can cancel an active swipe. Recenter before the pinch moves the photo.
          if (!success) {
            requestDirection(0);
            position.value = index;
            return;
          }
          const threshold = width * 0.2;
          let nextIndex = index;
          if (hasPrevious && (event.translationX > threshold || event.velocityX > 650)) {
            nextIndex = index - 1;
          } else if (event.translationX < -threshold || event.velocityX < -650) {
            if (hasNext) nextIndex = index + 1;
            else if (onSwipePastEnd) scheduleOnRN(onSwipePastEnd);
          }

          if (nextIndex === index) {
            requestDirection(0);
            position.value = withTiming(index, { duration: 180, easing: Easing.out(Easing.cubic) });
            return;
          }

          requestDirection(nextIndex - index);
          position.value = withTiming(nextIndex, { duration: 180, easing: Easing.out(Easing.cubic) }, (finished) => {
            if (!finished) return requestDirection(0);
            swipeDirection.value = 0;
            scheduleOnRN(commitIndex, nextIndex);
          });
        }),
    [
      commitIndex,
      gestureStart,
      hasNext,
      hasPrevious,
      index,
      interactive,
      items.length,
      requestDirection,
      swipeDirection,
      onSwipePastEnd,
      photo.zoomed,
      position,
      width,
    ]
  );
  const gesture = useMemo(() => Gesture.Race(Gesture.Simultaneous(swipe, pinch, pan), taps), [swipe, pinch, pan, taps]);

  const neighbors = [index - 1, index + 1].filter((i) => {
    const item = items[i];
    if (!item || (item.kind === 'device-media' && item.deviceItem.type === 'video')) return false;
    return (
      !local || i === index + direction || (warm === activeKey && mediaViewerSourceKey(item).startsWith('device:'))
    );
  });
  const nextSlide =
    slideshowActive && displayedSlide === activeKey && (hasNext || !onSwipePastEnd)
      ? getSlideshowAdvanceIndex(index, items.length)
      : undefined;
  if (nextSlide === 0 && index > 1) neighbors.push(0);
  const adjacent = neighbors.map((i) => items[i]);
  const pages = [resolved, ...useResolvedMedia(adjacent, true)];
  const track = (
    <Animated.View style={[{ width: '100%', height: '100%', overflow: 'visible' }, trackStyle]}>
      {[index, ...neighbors].map((itemIndex, page) => (
        <PagerPage key={mediaViewerSourceKey(items[itemIndex])} style={{ left: itemIndex * width, width }}>
          <PhotoZoomContext value={page === 0 ? photo : null}>
            <ViewerContent
              resolved={pages[page]}
              loadPreview={page === 0 || itemIndex === index + direction || itemIndex === nextSlide}
              onPreviewDisplay={page === 0 && slideshowActive ? setDisplayedSlide : undefined}
              slideshowActive={slideshowActive && page === 0}
              onPlaybackEnd={onPlaybackEnd}
            />
          </PhotoZoomContext>
        </PagerPage>
      ))}
    </Animated.View>
  );

  return (
    <PagerViewport onLayout={({ nativeEvent: { layout } }) => setViewport(layout)}>
      <GestureDetector gesture={gesture} touchAction={enabled ? 'none' : 'pan-y'} userSelect="none">
        <ViewerStage ref={stage} collapsable={false}>
          {track}
        </ViewerStage>
      </GestureDetector>
    </PagerViewport>
  );
}

function MediaViewerShell({
  items: originals,
  index,
  onIndexChange,
  onLoadMore,
  onClose,
  presentation = 'screen',
}: MediaViewerProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const original = originals[index];
  const originalKey = mediaViewerSourceKey(original);
  const [component, setComponent] = useState<{ key: string; fileId: string }>();
  const items = useMemo(() => {
    if (!component || original.kind !== 'media' || component.key !== originalKey) return originals;
    const pages = [...originals];
    pages[index] = { ...original, fileId: component.fileId };
    return pages;
  }, [originals, index, original, originalKey, component]);
  const source = items[index];
  const currentKey = source === original ? originalKey : mediaViewerSourceKey(source);
  const [resolved] = useResolvedMedia([source]);
  const media = resolved.data;
  const [controlsVisible, setControlsVisible] = useState(true);
  const [controlsFocused, setControlsFocused] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [slideshowActive, setSlideshowActive] = useState(false);
  const tvPlayer = useRef<VideoPlayer | null>(null);
  const webVideoView = useRef<VideoView>(null);
  const [videoState, setVideoState] = useState<'paused' | 'playing' | 'failed'>('paused');
  const videoPlaying = videoState === 'playing';
  const tv = isTV();
  const tvContent = tv && videoState !== 'failed' ? media?.kind : undefined;
  const tvVideo = tvContent === 'video';
  const playing = slideshowActive || videoPlaying;
  const [waitingForNext, setWaitingForNext] = useState<string | null>(null);
  const [slideshowDuration] = useState(getSlideshowDurationSeconds);
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const mobile = Platform.OS !== 'web' || width < theme.breakpointNumbers.sm;
  const slideshowAvailable = presentation === 'modal' && (tv || (Platform.OS === 'web' && !mobile));
  const navigationVisible = items.length > 1 || !!onLoadMore;
  const canWrap = slideshowActive && !onLoadMore && items.length > 1;
  const canPrevious = hasPrevious || canWrap;
  const canNext = hasNext || !!onLoadMore || canWrap;
  const title =
    media?.name ??
    (source.kind === 'device-media'
      ? source.deviceItem.filename
      : source.kind === 'file'
        ? fileBasename(source.fileUri) || source.fileUri
        : t('nav.viewer'));

  const stopSlideshow = useCallback(() => {
    setSlideshowActive(false);
    setWaitingForNext(null);
    if (Platform.OS !== 'web' || !document.fullscreenElement) return;
    void document.exitFullscreen().catch((error) => console.error('Failed to exit viewer fullscreen', error));
  }, []);

  const startSlideshow = useCallback(() => {
    if (!slideshowAvailable) return;
    if (videoPlaying) setVideoState('paused');
    setSlideshowActive(true);
    setControlsVisible(false);
    setControlsFocused(false);
    if (Platform.OS === 'web' && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement
        .requestFullscreen()
        .catch((error) => console.error('Failed to enter viewer fullscreen', error));
    }
  }, [slideshowAvailable, videoPlaying]);

  // Some TV browsers defer loading until play() runs inside the user's click or key event.
  // Expo's web player discards the promise, so handle blocked playback on the element itself.
  const playWebVideo = useCallback(() => {
    const video: HTMLVideoElement | null = webVideoView.current?.nativeRef.current;
    if (!video?.paused) return;
    void video.play().catch((error) => {
      if (webVideoView.current?.nativeRef.current !== video || error.name === 'AbortError') return;
      // The player reports unsupported formats through its statusChange listener.
      if (error.name === 'NotSupportedError') return;
      stopSlideshow();
      setVideoState('paused');
      setControlsVisible(true);
    });
  }, [stopSlideshow]);

  const setTvPlayback = useCallback(
    (play: boolean) => {
      if (!play) stopSlideshow();
      if (play && tvVideo && Platform.OS === 'web') playWebVideo();
      if (tvVideo) setVideoState(play ? 'playing' : 'paused');
      else if (play) startSlideshow();
    },
    [playWebVideo, startSlideshow, stopSlideshow, tvVideo]
  );

  const seek = useCallback((seconds: number) => {
    tvPlayer.current?.seekBy(seconds);
    setControlsVisible(true);
  }, []);

  const closeViewer = useCallback(() => {
    stopSlideshow();
    if (tv && Platform.OS === 'web' && window.history?.state?.tvViewer) window.history.back();
    onClose();
  }, [onClose, stopSlideshow, tv]);

  // Pointer-mode TV browsers can navigate history without delivering a Back key.
  // Keep the router's entry intact and add one step for the entire viewer session.
  const closeFromHistory = useEffectEvent(closeViewer);
  useEffect(() => {
    if (!tv || Platform.OS !== 'web' || presentation !== 'modal' || !window.history) return;
    const { history } = window;
    if (!history.state?.tvViewer) history.pushState({ ...history.state, tvViewer: true }, '');
    window.addEventListener('popstate', closeFromHistory);
    return () => window.removeEventListener('popstate', closeFromHistory);
  }, [tv, presentation]);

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
      setVideoState('paused');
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
    } else if (tv && controlsVisible) {
      setControlsVisible(false);
      setControlsFocused(false);
    } else if (tv && playing) {
      setTvPlayback(false);
    } else if (!tv && Platform.OS === 'web' && (!controlsVisible || slideshowActive)) {
      setControlsVisible(true);
      setControlsFocused(false);
      stopSlideshow();
    } else closeViewer();
    return true;
  }, [closeViewer, controlsVisible, infoOpen, playing, setTvPlayback, slideshowActive, stopSlideshow, tv]);

  const toggleControls = useCallback(() => setControlsVisible((visible) => !visible), []);

  const handleTvEvent = useCallback(
    (key: TVKey) => {
      const action = getTvViewerAction(key, controlsFocused, tvContent);
      if (!action) return false;
      if (action === 'back') return handleEscapeOrBack();
      if (action === 'playPause') {
        setTvPlayback(!playing);
        setControlsVisible(playing);
        setControlsFocused(false);
      } else if (action === 'play' || action === 'pause' || action === 'stop') {
        if ((action === 'play') !== playing) setTvPlayback(action === 'play');
      } else if (tvVideo && (action === 'rewind' || action === 'fastForward')) {
        seek(action === 'rewind' ? -10 : 10);
      } else if (action === 'toggle-controls') {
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
      return true;
    },
    [
      handleEscapeOrBack,
      canNext,
      canPrevious,
      controlsFocused,
      tvContent,
      navigate,
      playing,
      seek,
      setTvPlayback,
      toggleControls,
      tvVideo,
    ]
  );

  useEffect(() => {
    setInfoOpen(false);
  }, [currentKey]);

  const timedSlide = videoState === 'failed' || (!!media && media.kind !== 'video' && media.kind !== 'audio');
  useEffect(() => {
    if (!slideshowActive || waitingForNext || !timedSlide) return;
    const timer = setTimeout(advanceSlideshow, slideshowDuration * 1000);
    return () => clearTimeout(timer);
  }, [currentKey, timedSlide, slideshowActive, slideshowDuration, waitingForNext]);

  useEffect(() => {
    if (Platform.OS === 'web' || !slideshowActive) return;
    void activateKeepAwakeAsync('StowfinchSlideshow').catch((error) =>
      console.error('Failed to keep the screen awake during slideshow', error)
    );
    return () => {
      void deactivateKeepAwake('StowfinchSlideshow').catch((error) =>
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
      if (!tv) setControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, [tv]);

  useEffect(() => {
    if (Platform.OS !== 'web' || tv) return;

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
  }, [canNext, canPrevious, controlsVisible, handleEscapeOrBack, infoOpen, navigate, tv]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleEscapeOrBack);
    return () => subscription.remove();
  }, [handleEscapeOrBack]);

  const SlideshowIcon = slideshowActive ? Icon.Pause : Icon.Play;
  const slideshowAction = {
    accessibilityLabel: t(slideshowActive ? 'viewer.pause' : 'viewer.play'),
    accessibilityState: { selected: slideshowActive },
    onPress: slideshowActive ? stopSlideshow : startSlideshow,
  };
  const bottomControls =
    controlsVisible && (navigationVisible || slideshowAvailable) ? (
      <BottomControls
        key={controlsFocused ? 'controls-focused' : 'controls-display'}
        pointerEvents="box-none"
        style={{
          paddingBottom: insets.bottom + Number.parseFloat(tv ? theme.spacing[600] : theme.spacing[400]),
          paddingRight: insets.right + Number.parseFloat(tv ? theme.spacing[800] : theme.spacing[400]),
        }}
      >
        {navigationVisible ? (
          <IconButton
            icon={Icon.ChevronLeft}
            iconSize={24}
            disabled={!canPrevious}
            focusable={tv ? controlsFocused : undefined}
            onPress={() => navigate(-1)}
            accessibilityLabel={t('viewer.previous')}
            {...preferredTVFocus(tv && controlsFocused && !tvVideo && canPrevious)}
          />
        ) : null}
        {navigationVisible ? (
          <IconButton
            icon={Icon.ChevronRight}
            iconSize={24}
            disabled={!canNext}
            focusable={tv ? controlsFocused : undefined}
            onPress={() => navigate(1)}
            accessibilityLabel={t('viewer.next')}
            {...preferredTVFocus(tv && controlsFocused && !tvVideo && !canPrevious && canNext)}
          />
        ) : null}
        {tvVideo && (
          <>
            <Button
              variant="tertiary"
              focusable={controlsFocused}
              onPress={() => seek(-10)}
              accessibilityLabel={t('viewer.seekBack')}
            >
              −10
            </Button>
            <IconButton
              icon={playing ? Icon.Pause : Icon.Play}
              iconSize={22}
              focusable={controlsFocused}
              {...preferredTVFocus(controlsFocused)}
              accessibilityLabel={t(playing ? 'viewer.pauseVideo' : 'viewer.playVideo')}
              onPress={() => setTvPlayback(!playing)}
            />
            <Button
              variant="tertiary"
              focusable={controlsFocused}
              onPress={() => seek(10)}
              accessibilityLabel={t('viewer.seekForward')}
            >
              +10
            </Button>
          </>
        )}
        {slideshowAvailable &&
          (tv ? (
            <Button
              {...slideshowAction}
              variant="tertiary"
              focusable={controlsFocused}
              {...preferredTVFocus(controlsFocused && !tvVideo && !canPrevious && !canNext)}
            >
              <SlideshowIcon size={22} aria-hidden />
              {slideshowAction.accessibilityLabel}
            </Button>
          ) : (
            <IconButton {...slideshowAction} icon={SlideshowIcon} iconSize={22} />
          ))}
      </BottomControls>
    ) : null;

  const content = (
    <Root>
      {tv ? <TVRemote modal={presentation === 'modal'} onKey={handleTvEvent} /> : null}
      {controlsVisible ? (
        <TopControls
          style={
            presentation === 'modal'
              ? { paddingTop: insets.top + Number.parseFloat(tv ? theme.spacing[600] : theme.spacing[200]) }
              : undefined
          }
        >
          <NavigationLabel pointerEvents="none">
            <Text.S numberOfLines={1} color={theme.colors.text.light}>
              {title}
            </Text.S>
          </NavigationLabel>
          {tv && Platform.OS === 'web' && (
            <IconButton
              icon={Icon.X}
              size="large"
              focusable={false}
              onPress={closeViewer}
              accessibilityLabel={t('viewer.close')}
            />
          )}
          {!tv ? (
            <ControlButtons>
              {media && <ViewerFileActions media={media} iconOnly onDownload={stopSlideshow} />}
              <IconButton
                icon={Icon.Info}
                onPress={() => {
                  stopSlideshow();
                  setInfoOpen(true);
                }}
                accessibilityLabel={t('viewer.info')}
                accessibilityState={{ expanded: infoOpen }}
              />
              <IconButton icon={Icon.X} onPress={closeViewer} accessibilityLabel={t('viewer.close')} />
            </ControlButtons>
          ) : null}
        </TopControls>
      ) : null}

      <ViewerStage>
        {tv ? (
          // A neighboring native video can steal D-pad focus and a decoder from the current item.
          <ViewerContent
            key={currentKey}
            resolved={resolved}
            slideshowActive={slideshowActive}
            onPlaybackEnd={() => {
              if (slideshowActive && canNext) goNext();
              else {
                setTvPlayback(false);
                setControlsVisible(true);
              }
            }}
            tv={{
              playerRef: tvPlayer,
              ...(Platform.OS === 'web' && { webViewRef: webVideoView, playWebVideo }),
              controlsVisible,
              playing: videoPlaying,
              onFailure: () => setVideoState('failed'),
            }}
          />
        ) : (
          <ViewerPager
            items={items}
            index={index}
            resolved={resolved}
            onIndexChange={onIndexChange}
            onSwipePastEnd={!hasNext && onLoadMore ? goNext : undefined}
            onImagePress={toggleControls}
            interactive={mobile && !infoOpen}
            imageActive={media?.kind === 'image' && !infoOpen}
            slideshowActive={slideshowActive}
            onPlaybackEnd={goNext}
          />
        )}
        {tv && Platform.OS === 'web' && (tvVideo || tvContent === 'image' || !controlsVisible) && (
          <Pressable
            accessible={false}
            focusable={false}
            style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}
            onPress={() => {
              if (!tvVideo || slideshowActive) return toggleControls();
              setTvPlayback(!playing);
              setControlsVisible(playing);
              setControlsFocused(false);
            }}
          >
            {tvVideo && !playing && controlsVisible && (
              <TvPlayBadge pointerEvents="none">
                <Icon.Play size={44} color={theme.colors.text.light} aria-hidden />
              </TvPlayBadge>
            )}
          </Pressable>
        )}
      </ViewerStage>

      {tv ? (
        <TVFocusGroup
          key={controlsFocused ? 'tv-controls' : 'tv-content'}
          trap
          pointerEvents="box-none"
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
        >
          {!controlsFocused ? (
            <TvContentFocusTarget
              focusable
              {...preferredTVFocus(true)}
              accessible={false}
              pointerEvents="none"
              aria-hidden
            />
          ) : null}
          {bottomControls}
        </TVFocusGroup>
      ) : (
        bottomControls
      )}

      <SideDrawer
        accessibilityLabel={t('files.info.title')}
        open={infoOpen}
        side="right"
        mode="overlay"
        width={Math.min(width, 480)}
        onClose={() => setInfoOpen(false)}
        panel={
          <MediaViewerInfo
            key={currentKey}
            source={source}
            onClose={() => setInfoOpen(false)}
            currentFile={media}
            imageSettings={
              media?.kind === 'image' && (
                <ShowOriginalsSwitch
                  info={!media.device && needsConvertedPreview(media) ? t('viewer.convertedPreview') : undefined}
                />
              )
            }
            onSelectComponent={(fileId) => {
              setComponent(fileId ? { key: originalKey, fileId } : undefined);
              setInfoOpen(false);
            }}
          />
        }
      />
    </Root>
  );

  // React Native Web claims focus when the fade ends, even if the details drawer has already opened.
  return presentation === 'modal' ? (
    <FullScreenModal
      accessibilityLabel={title}
      animationType={Platform.OS === 'web' || originalKey.startsWith('device:') ? 'none' : 'fade'}
      onRequestClose={() => void handleEscapeOrBack()}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>{content}</GestureHandlerRootView>
    </FullScreenModal>
  ) : (
    content
  );
}

export function MediaViewer(props: MediaViewerProps) {
  return props.items[props.index] ? <MediaViewerShell {...props} /> : null;
}
