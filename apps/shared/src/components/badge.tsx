import { Children, forwardRef, type ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { IconProvider } from '../assets/icons';
import { baseColors, type ThemeColors } from '../config/colors';
import { theme, useThemeColors } from '../config/theme';
import { TextProvider } from './text';

export type BadgeSize = 'sm' | 'md' | 'lg';
export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export type BadgeProps = Omit<ViewProps, 'children'> & {
  children?: ReactNode;
  size?: BadgeSize;
  variant?: BadgeVariant;
  textColor?: string;
  backgroundColor?: string;
};

type ResolvedBadgeSize = 'sm' | 'md' | 'lg';

type StyledProps = {
  $size: ResolvedBadgeSize;
  $backgroundColor: string;
  $borderColor: string;
};

const Container = styled.View<StyledProps>`
  flex-direction: row;
  align-self: flex-start;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  gap: ${theme.spacing[100]};
  border: ${theme.borderWeight[25]} solid ${({ $borderColor }) => $borderColor};
  border-radius: ${theme.radius.full};
  background-color: ${({ $backgroundColor }) => $backgroundColor};
  ${({ $size }) =>
    $size === 'sm'
      ? css`
          padding: ${theme.spacing[50]} ${theme.spacing[200]};
        `
      : $size === 'lg'
        ? css`
            padding: ${theme.spacing[100]} ${theme.spacing[200]};
          `
        : css`
            padding: ${theme.spacing[100]} ${theme.spacing[300]};
          `}
`;

const BadgeText = styled.Text<{ $size: ResolvedBadgeSize; $color: string }>`
  ${({ $size }) => ($size === 'sm' ? theme.text.caption : $size === 'lg' ? theme.text.M : theme.text.S)}
  color: ${({ $color }) => $color};
`;

const getVariantStyles = (colors: ThemeColors, variant: BadgeVariant) => {
  const styles: Record<BadgeVariant, { backgroundColor: string; borderColor: string; textColor: string }> = {
    neutral: {
      backgroundColor: colors.surface.default,
      borderColor: colors.neutral.base,
      textColor: colors.text.secondary,
    },
    success: {
      backgroundColor: colors.success.default,
      borderColor: colors.success.default,
      textColor: colors.text.light,
    },
    warning: {
      backgroundColor: colors.warning.default,
      borderColor: colors.warning.default,
      textColor: baseColors.base.black,
    },
    error: {
      backgroundColor: colors.error.default,
      borderColor: colors.error.default,
      textColor: colors.text.light,
    },
    info: {
      backgroundColor: colors.info.default,
      borderColor: colors.info.default,
      textColor: colors.text.light,
    },
  };

  return styles[variant];
};

export const Badge = forwardRef<View, BadgeProps>(
  ({ children, size = 'md', variant = 'neutral', textColor, backgroundColor, style, ...props }, ref) => {
    const colors = useThemeColors();
    const variantStyles = getVariantStyles(colors, variant);
    const resolvedBackgroundColor = backgroundColor ?? variantStyles.backgroundColor;
    const resolvedBorderColor = backgroundColor ?? variantStyles.borderColor;
    const resolvedTextColor = textColor ?? variantStyles.textColor;

    return (
      <Container
        {...props}
        ref={ref}
        style={style}
        $size={size}
        $backgroundColor={resolvedBackgroundColor}
        $borderColor={resolvedBorderColor}
      >
        <TextProvider color={resolvedTextColor}>
          <IconProvider color={resolvedTextColor}>
            {Children.map(children, (child) =>
              typeof child === 'string' || typeof child === 'number' ? (
                <BadgeText $size={size} $color={resolvedTextColor}>
                  {child}
                </BadgeText>
              ) : (
                child
              )
            )}
          </IconProvider>
        </TextProvider>
      </Container>
    );
  }
);

Badge.displayName = 'Badge';
