import type { ViewProps } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import styled from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';

const Track = styled.View`
  overflow: hidden;
  width: 100%;
  height: ${theme.spacing[100]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.medium};
`;

type Props = Omit<ViewProps, 'children'> & {
  label: string;
  value: number;
};

export const ProgressBar = ({ label, value, ...props }: Props) => {
  const { primary } = useThemeColors();
  const progress = Math.max(0, Math.min(100, value));
  const fill = useAnimatedStyle(() => ({ width: withTiming(`${progress}%` as const, { duration: 160 }) }));
  return (
    <Track
      {...props}
      accessible
      role="progressbar"
      accessibilityLabel={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress}
    >
      <Animated.View style={[{ height: '100%', borderRadius: 2, backgroundColor: primary.inverted }, fill]} />
    </Track>
  );
};
