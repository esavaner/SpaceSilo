import { type ReactNode, useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector, PointerType } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Icon, useThemeColors } from '@repo/shared/native';

type Props = { read: boolean; onRead: () => void; children: ReactNode };
const threshold = 64;
const touchDevice = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);

export function SwipeToRead({ read, onRead, children }: Props) {
  const colors = useThemeColors();
  const offset = useSharedValue(0);
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!read && touchDevice)
        .maxPointers(1)
        .activeOffsetX([-14, 14])
        .failOffsetY([-10, 10])
        .cancelsTouchesInView(true)
        .onUpdate(({ translationX, pointerType }) => {
          if (pointerType === PointerType.MOUSE) return;
          offset.value = Math.max(-threshold, Math.min(threshold, translationX));
        })
        .onFinalize(({ translationX, translationY, pointerType }, success) => {
          if (offset.value) offset.value = withTiming(0, { duration: 160 });
          if (!success || pointerType === PointerType.MOUSE) return;
          const distance = Math.abs(translationX);
          if (distance >= threshold && distance > Math.abs(translationY)) scheduleOnRN(onRead);
        }),
    [offset, onRead, read]
  );
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  const reveal = useAnimatedStyle(() => ({ opacity: Math.abs(offset.value) / threshold }));
  return (
    <GestureDetector gesture={pan} touchAction="pan-y" userSelect="auto" enableContextMenu>
      <View collapsable={false} style={{ overflow: 'hidden', width: '100%' }}>
        <Animated.View
          aria-hidden
          pointerEvents="none"
          style={[styles.feedback, { backgroundColor: colors.primary.default }, reveal]}
        >
          <Icon.Check color={colors.text.light} size={24} />
          <Icon.Check color={colors.text.light} size={24} />
        </Animated.View>
        <Animated.View style={[{ backgroundColor: colors.surface.default }, slide]}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  feedback: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: (threshold - 24) / 2,
  },
});
