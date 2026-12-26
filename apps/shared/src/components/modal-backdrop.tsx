import { Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

// The drawer and dialog animate their own content above the same full-screen backdrop.
export const overlayModalProps = {
  transparent: true,
  animationType: 'none',
  statusBarTranslucent: true,
  navigationBarTranslucent: true,
  hardwareAccelerated: true,
} as const;

// Keep opacity on the blur layer and the hit target out of keyboard and TV focus.
const backdrop: ViewStyle & { backdropFilter?: string } = {
  backgroundColor: 'rgba(0, 0, 0, 0.4)',
  ...(Platform.OS === 'web' ? { backdropFilter: 'blur(10px)' } : {}),
};

export const ModalBackdrop = ({ progress, onPress }: { progress: SharedValue<number>; onPress?: () => void }) => {
  const style = useAnimatedStyle(() => ({ opacity: progress.value }));
  return (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, backdrop, style]} />
      {Platform.OS === 'web' ? (
        <View style={StyleSheet.absoluteFill} aria-hidden {...{ onClick: onPress }} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={onPress} accessible={false} focusable={false} aria-hidden />
      )}
    </>
  );
};
