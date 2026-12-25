import { useId } from 'react';
import { ActivityIndicator, Modal, Platform, StyleSheet, type ViewProps } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import styled, { css } from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';
import { BrandMark } from './brand-mark';
import { useWebScrollLock } from './component-utils';
import { Text } from './text';

const InlineWrapper = styled.View`
  align-self: flex-start;
  ${
    Platform.OS === 'web' &&
    css`
      display: inline-flex;
    `
  }
`;

const BlockWrapper = styled.View`
  width: 100%;
  min-height: 120px;
  align-items: center;
  justify-content: center;
`;

const FullPageWrapper = styled.View`
  overflow: hidden;
  align-items: center;
  justify-content: center;
  padding: ${theme.spacing[600]};
  gap: ${theme.spacing[600]};
  background-color: ${theme.colors.surface.gradient.start};
`;

const OrbitBackdrop = styled.View`
  align-items: center;
  justify-content: center;
`;

function LoaderBackdrop() {
  const { surface, primary, text, base } = useThemeColors();
  const gradientId = useId().replace(/:/g, '');

  return (
    <OrbitBackdrop style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} aria-hidden>
        <Defs>
          <LinearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor={surface.gradient.end} />
            <Stop offset="42%" stopColor={surface.gradient.start} />
            <Stop offset="100%" stopColor={primary.active} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
      <Svg
        width={720}
        height={720}
        viewBox="-360 -360 720 720"
        style={{ position: 'relative', flexShrink: 0 }}
        aria-hidden
      >
        {[150, 228, 336].map((radius) => (
          <Circle
            key={radius}
            r={radius}
            fill={primary.active}
            fillOpacity={0.06}
            stroke={text.light}
            strokeOpacity={0.16}
          />
        ))}
        <Path fill={text.light} d="M90 -132Q91 -121 100 -120Q91 -119 90 -108Q89 -119 80 -120Q89 -121 90 -132" />
        <Circle cx={-116} cy={196} r={12} fill={base.yellow[400]} />
        <Path
          d="M-128 196C-154 213 -77 188 -105 191"
          fill="none"
          stroke={base.blue[100]}
          strokeWidth={2.5}
          strokeLinecap="round"
        />
        <Circle cx={-120} cy={-314} r={5} fill={base.blue[200]} />
      </Svg>
    </OrbitBackdrop>
  );
}

const Brand = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
`;

type Props = ViewProps & {
  size?: number;
  color?: string;
  onRequestClose?: () => void;
} & ({ block?: boolean; fullPage?: false; title?: never } | { block?: false; fullPage: true; title?: string });

export const Loader = ({ block, fullPage, title, size, color: colorProp, onRequestClose, ...rest }: Props) => {
  const colors = useThemeColors();
  const color = colorProp ?? (fullPage ? colors.text.light : colors.primary.inverted);
  useWebScrollLock(!!fullPage);

  const props = {
    accessible: true,
    role: 'progressbar' as const,
    accessibilityLiveRegion: 'polite' as const,
    accessibilityLabel: 'Loading',
    ...rest,
  };

  const indicator = <ActivityIndicator aria-hidden size={size ?? (fullPage || block ? 28 : 18)} color={color} />;

  if (fullPage) {
    return (
      // Loading remains blocking unless the caller explicitly allows dismissal.
      <Modal
        accessibilityLabel={props.accessibilityLabel}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
        onRequestClose={onRequestClose ?? (() => {})}
      >
        <FullPageWrapper {...props} style={[props.style, StyleSheet.absoluteFill]}>
          <LoaderBackdrop />
          <Brand aria-hidden>
            <BrandMark size={40} ringColor={colors.base.blue[100]} />
            {title && (
              <Text.H2
                color={colors.text.light}
                weight={700}
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{ flexShrink: 1 }}
              >
                {title}
              </Text.H2>
            )}
          </Brand>
          {indicator}
        </FullPageWrapper>
      </Modal>
    );
  }

  return block ? (
    <BlockWrapper {...props}>{indicator}</BlockWrapper>
  ) : (
    <InlineWrapper {...props}>{indicator}</InlineWrapper>
  );
};
