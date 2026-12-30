import { BlurView } from 'expo-blur';
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { useBackdropTarget } from './modal-surface';

// Keep opacity on the blur layer and the hit target out of keyboard and TV focus.
const webBackdrop: ViewStyle & { backdropFilter: string } = {
  backgroundColor: 'rgba(0, 0, 0, 0.4)',
  backdropFilter: 'blur(10px)',
};

export const ModalBackdrop = ({ progress, onPress }: { progress: SharedValue<number>; onPress?: () => void }) => {
  const style = useAnimatedStyle(() => ({ opacity: progress.value }));
  const target = useBackdropTarget();
  const blur = !!target || (Platform.OS === 'ios' && !Platform.isTV);
  return (
    <>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, Platform.OS === 'web' && webBackdrop, style]}
      >
        {blur && (
          <BlurView
            style={StyleSheet.absoluteFill}
            tint="dark"
            intensity={36}
            blurReductionFactor={2}
            blurTarget={target}
            blurMethod="dimezisBlurViewSdk31Plus"
          />
        )}
        {Platform.OS !== 'web' && (
          <View
            style={[StyleSheet.absoluteFill, { backgroundColor: blur ? 'rgba(0, 0, 0, 0.35)' : 'rgba(0, 0, 0, 0.62)' }]}
          />
        )}
      </Animated.View>
      {Platform.OS === 'web' ? (
        <View style={StyleSheet.absoluteFill} aria-hidden {...{ onClick: onPress }} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={onPress} accessible={false} focusable={false} aria-hidden />
      )}
    </>
  );
};
