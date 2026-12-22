import { Button, Icon, useThemeColors } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Easing, Platform, RefreshControl } from 'react-native';
import { refreshPage, type PageRefresh } from '@/lib/page-refresh';
import { useServerContext } from '@/providers/ServerProvider';

export function usePageRefresh(target?: PageRefresh, backgroundRefresh = false) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const client = useQueryClient();
  const { allServers } = useServerContext();
  const [manualRefresh, setManualRefresh] = useState(false);
  const refreshing = manualRefresh || backgroundRefresh;
  const busy = useRef(false);
  const rotation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!refreshing) return;
    const animation = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 800,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== 'web',
      })
    );
    animation.start();
    return () => {
      animation.stop();
      rotation.setValue(0);
    };
  }, [refreshing, rotation]);

  if (!target) return {};
  const onRefresh = async () => {
    if (busy.current || backgroundRefresh) return;
    busy.current = true;
    if (target.page === 'gallery') target.onRefreshStart?.();
    setManualRefresh(true);
    try {
      await refreshPage(client, allServers, target, (server) =>
        toast.error('refreshFailed', t('connections.loadFailed', { server }))
      );
    } finally {
      busy.current = false;
      setManualRefresh(false);
    }
  };

  const rotate = rotation.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return {
    refreshButton: (
      <Button
        isIcon
        center
        size="large"
        title={t(target.page === 'server' ? 'connections.refresh' : 'refresh')}
        variant="tertiary"
        accessibilityLabel={t(target.page === 'server' ? 'connections.refresh' : 'refresh')}
        accessibilityState={{ busy: refreshing }}
        disabled={refreshing}
        onPress={onRefresh}
      >
        <Animated.View style={{ transform: [{ rotate }] }}>
          <Icon.RefreshCw size={20} aria-hidden />
        </Animated.View>
      </Button>
    ),
    refreshControl:
      Platform.OS !== 'web' && !Platform.isTV ? (
        <RefreshControl
          refreshing={manualRefresh}
          onRefresh={onRefresh}
          tintColor={colors.primary.default}
          colors={[colors.primary.default]}
          progressBackgroundColor={colors.surface.default}
        />
      ) : undefined,
  };
}
