import { Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Platform, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import styled from 'styled-components/native';
import { galleryDragOffset } from '@/utils/gallery-window';
import type { GalleryScrollMetrics } from './GalleryBrowserGrid';

const HANDLE = 56;
const INSET = 6;
const native = Platform.OS !== 'web';

const DateBubble = styled.View`
  position: absolute;
  right: 56px;
  padding: ${theme.spacing[200]} ${theme.spacing[400]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.primary.default};
`;

type Frame = GalleryScrollMetrics & { time: number; heading?: string; push: number };
export type GalleryScrubberHandle = { update: (frame: Frame, scrolling: boolean) => void };

// A sibling of the scroller owns this gesture. Neither long-press selection
// nor pull-to-refresh ever sees the pointer, even when it leaves the handle.
export const GalleryScrubber = memo(function GalleryScrubber({
  ref,
  onSeek,
  onDrag,
}: {
  ref: Ref<GalleryScrubberHandle>;
  onSeek: (offset: number) => void;
  onDrag: (active: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const month = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { month: 'long', year: 'numeric' }),
    [i18n.language]
  );
  const [label, setLabel] = useState('');
  const [heading, setHeading] = useState<string>();
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [opacity] = useState(() => new Animated.Value(0));
  const position = useSharedValue(0);
  const trackHeight = useSharedValue(0);
  const start = useSharedValue(0);
  const translate = useAnimatedStyle(() => ({ transform: [{ translateY: position.value }] }));
  const [push] = useState(() => new Animated.Value(0));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frame = useRef<Frame | undefined>(undefined);
  const dragging = useRef(false);
  const scheduled = useRef<number | undefined>(undefined);
  const latest = useRef(0);
  const actions = useRef({ onSeek, onDrag });
  actions.current = { onSeek, onDrag };
  const hideLater = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 250, useNativeDriver: native }).start(({ finished }) => {
        if (finished) setVisible(false);
      });
    }, 1400);
  }, [opacity]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (scheduled.current !== undefined) cancelAnimationFrame(scheduled.current);
    },
    []
  );
  useImperativeHandle(
    ref,
    () => ({
      update(next, scrolling) {
        frame.current = next;
        setHeading(next.heading);
        push.setValue(next.push);
        const max = next.contentHeight - next.viewportHeight;
        const track = next.viewportHeight - HANDLE - 2 * INSET;
        if (max <= 1 || track <= 0) {
          setVisible(false);
          return;
        }
        setLabel(month.format(next.time));
        if (dragging.current) return;
        trackHeight.value = track;
        position.value = Math.min(1, Math.max(0, next.offsetY / max)) * track;
        if (scrolling) {
          opacity.setValue(1);
          setVisible(true);
          hideLater();
        }
      },
    }),
    [hideLater, month, opacity, position, push, trackHeight]
  );
  const begin = useCallback(() => {
    if (!frame.current) return;
    clearTimeout(timer.current);
    opacity.setValue(1);
    dragging.current = true;
    setExpanded(true);
    actions.current.onDrag(true);
  }, [opacity]);
  const flush = useCallback(() => {
    scheduled.current = undefined;
    const current = frame.current;
    if (!current || !dragging.current) return;
    actions.current.onSeek(latest.current * Math.max(0, current.contentHeight - current.viewportHeight));
  }, []);
  const move = useCallback(
    (fraction: number) => {
      latest.current = fraction;
      if (scheduled.current === undefined) scheduled.current = requestAnimationFrame(flush);
    },
    [flush]
  );
  const finish = useCallback(
    (fraction: number) => {
      if (scheduled.current !== undefined) cancelAnimationFrame(scheduled.current);
      latest.current = fraction;
      flush();
      dragging.current = false;
      setExpanded(false);
      actions.current.onDrag(false);
      hideLater();
    },
    [flush, hideLater]
  );
  // Keep the thumb under the finger on the UI thread. Absolute coordinates
  // stay stable when its own view translates or a user reverses direction.
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .maxPointers(1)
        .onBegin(({ absoluteY }) => {
          start.value = absoluteY - position.value;
          scheduleOnRN(begin);
        })
        .onUpdate(({ absoluteY }) => {
          const fraction = galleryDragOffset(0, absoluteY - start.value, trackHeight.value, 1);
          position.value = fraction * trackHeight.value;
          scheduleOnRN(move, fraction);
        })
        .onFinalize(() => {
          scheduleOnRN(finish, trackHeight.value > 0 ? position.value / trackHeight.value : 0);
        }),
    [begin, finish, move, position, start, trackHeight]
  );

  return (
    <>
      {heading && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            paddingHorizontal: parseFloat(theme.spacing[300]),
            backgroundColor: colors.surface.weak,
            transform: [{ translateY: push }],
          }}
        >
          <Text weight={700} numberOfLines={1}>
            {heading}
          </Text>
        </Animated.View>
      )}
      {visible && (
        <Reanimated.View
          pointerEvents="box-none"
          style={[
            {
              position: 'absolute',
              top: INSET,
              left: 0,
              right: 0,
              height: HANDLE,
              justifyContent: 'center',
              alignItems: 'flex-end',
            },
            translate,
          ]}
        >
          {expanded && (
            <DateBubble pointerEvents="none">
              <Text weight={700} numberOfLines={1} color={theme.colors.text.light}>
                {label}
              </Text>
            </DateBubble>
          )}
          <GestureDetector gesture={gesture} touchAction="none">
            <Animated.View
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('gallery.timeline')}
              accessibilityValue={{ text: label }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={({ nativeEvent: { actionName } }) => {
                const current = frame.current;
                if (!current) return;
                actions.current.onSeek(
                  galleryDragOffset(
                    current.offsetY,
                    actionName === 'increment' ? 1 : -1,
                    10,
                    current.contentHeight - current.viewportHeight
                  )
                );
              }}
              style={{ width: 48, height: HANDLE, justifyContent: 'center', alignItems: 'flex-end', opacity }}
            >
              <View
                pointerEvents="none"
                style={{
                  backgroundColor: expanded ? colors.primary.default : colors.overlay,
                  borderRadius: HANDLE / 2,
                  marginRight: INSET,
                  width: expanded ? 36 : 24,
                  height: expanded ? HANDLE : 46,
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              >
                <Icon.ChevronUp size={18} color={colors.text.light} aria-hidden />
                <Icon.ChevronDown size={18} color={colors.text.light} aria-hidden />
              </View>
            </Animated.View>
          </GestureDetector>
        </Reanimated.View>
      )}
    </>
  );
});
