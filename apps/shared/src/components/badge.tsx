import { forwardRef } from 'react';
import type { ViewInstance, ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { contrastTextColor } from '../config/colors';
import { theme, useThemeColors } from '../config/theme';
import { labelContent } from './label-content';

export type BadgeSize = 'sm' | 'md' | 'lg';
export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export type BadgeProps = ViewProps & {
  size?: BadgeSize;
  variant?: BadgeVariant;
  textColor?: string;
  backgroundColor?: string;
};

type StyledProps = {
  $size: BadgeSize;
  $backgroundColor: string;
  $borderColor: string;
};

const Container = styled.View<StyledProps>`
  flex-direction: row;
  align-self: flex-start;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  max-width: 100%;
  gap: ${theme.spacing[100]};
  border: ${theme.borderWeight[25]} solid ${({ $borderColor }) => $borderColor};
  border-radius: ${theme.radius[600]};
  background-color: ${({ $backgroundColor }) => $backgroundColor};
  padding: 0 ${theme.spacing[200]};
  min-height: ${({ $size }) => ($size === 'sm' ? 18 : $size === 'lg' ? 32 : 24)}px;
`;

const BadgeText = styled.Text<{ $size: BadgeSize; $color: string }>`
  flex-shrink: 1;
  ${({ $size }) => ($size === 'sm' ? theme.text.caption : $size === 'lg' ? theme.text.M : theme.text.S)}
  color: ${({ $color }) => $color};
`;

export const Badge = forwardRef<ViewInstance, BadgeProps>(
  ({ children, size = 'md', variant = 'neutral', textColor, backgroundColor, ...props }, ref) => {
    const colors = useThemeColors();
    const neutral = variant === 'neutral';
    const resolvedBackgroundColor =
      backgroundColor ??
      (neutral ? colors.surface.stronger : variant === 'error' ? colors.error.base : colors[variant].default);
    const resolvedBorderColor = neutral && !backgroundColor ? colors.surface.darker : resolvedBackgroundColor;
    const resolvedTextColor =
      textColor ??
      (neutral && !backgroundColor
        ? colors.text.secondary
        : contrastTextColor(resolvedBackgroundColor, colors.surface.weak));

    return (
      <Container
        {...props}
        ref={ref}
        $size={size}
        $backgroundColor={resolvedBackgroundColor}
        $borderColor={resolvedBorderColor}
      >
        {labelContent(resolvedTextColor, children, (text) => (
          <BadgeText $size={size} $color={resolvedTextColor}>
            {text}
          </BadgeText>
        ))}
      </Container>
    );
  }
);

Badge.displayName = 'Badge';
