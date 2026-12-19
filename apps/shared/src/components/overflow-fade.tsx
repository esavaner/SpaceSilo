import { useId, useState } from 'react';
import { Platform, type NativeScrollEvent, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import styled, { css } from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';

const BUFFER = 15;
const RIGHT_PADDING = '12px';

type Props = ViewProps & { maxHeight?: number };

const Wrapper = styled.View`
  position: relative;
  ${
    Platform.OS === 'web' &&
    css`
      transition: all 0.5s ease;
    `
  }
`;

const Scroller = styled.ScrollView<{ $maxHeight?: number }>`
  flex-grow: 0;
  max-height: ${({ $maxHeight }) => ($maxHeight ? `${$maxHeight}px` : '100%')};
  padding-right: ${RIGHT_PADDING};
  ${
    Platform.OS === 'web' &&
    css`
      transition: all 0.5s ease;
      scrollbar-color: rgba(0, 0, 0, 0.2) transparent;
      ::-webkit-scrollbar-track {
        background: transparent;
      }
    `
  }
`;

const FadeOverlay = styled.View<{ $bottom: boolean; $visible: boolean }>`
  position: absolute;
  left: 0;
  right: ${RIGHT_PADDING};
  height: 64px;
  ${({ $bottom }) => ($bottom ? 'bottom: 0;' : 'top: 0;')}
  ${({ $bottom }) =>
    $bottom
      ? css`
          border-bottom-left-radius: ${theme.radius[300]};
          border-bottom-right-radius: ${theme.radius[300]};
        `
      : css`
          border-top-left-radius: ${theme.radius[300]};
          border-top-right-radius: ${theme.radius[300]};
        `}
  opacity: ${({ $visible }) => ($visible ? 1 : 0)};
  pointer-events: none;
  ${
    Platform.OS === 'web' &&
    css`
      transition: all 0.5s ease;
    `
  }
`;

export const OverflowFade = ({ children, maxHeight, ...rest }: Props) => {
  const gradientId = useId().replace(/:/g, '');
  const colors = useThemeColors();
  const [scrollTop, setScrollTop] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const canScroll = contentHeight > containerHeight + BUFFER;
  const atTop = !canScroll || scrollTop <= BUFFER;
  const atBottom = !canScroll || scrollTop + containerHeight >= contentHeight - BUFFER;
  const fadeColor = colors.surface.weak;

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setScrollTop(event.nativeEvent.contentOffset.y);
  };

  return (
    <Wrapper {...rest}>
      <Scroller
        $maxHeight={maxHeight}
        onLayout={(event) => setContainerHeight(event.nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => setContentHeight(height)}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </Scroller>
      {(['top', 'bottom'] as const).map((edge) => (
        <FadeOverlay
          key={edge}
          $bottom={edge === 'bottom'}
          $visible={edge === 'top' ? !atTop : !atBottom}
          aria-hidden
          pointerEvents="none"
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient
                id={`${gradientId}-${edge}`}
                x1="0%"
                y1={edge === 'top' ? '0%' : '100%'}
                x2="0%"
                y2={edge === 'top' ? '100%' : '0%'}
              >
                <Stop offset="0%" stopColor={fadeColor} />
                <Stop offset="100%" stopColor={fadeColor} stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#${gradientId}-${edge})`} />
          </Svg>
        </FadeOverlay>
      ))}
    </Wrapper>
  );
};
