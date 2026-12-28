import { createContext, forwardRef, useContext, type ReactNode } from 'react';
import { Text as NativeText, type TextInstance } from 'react-native';
import styled, { type RuleSet } from 'styled-components/native';
import { theme } from '../config/theme';

const TextColorContext = createContext<string | undefined>(undefined);

type TextProviderProps = {
  color?: string;
  children?: ReactNode;
};

export const TextProvider = ({ color, children }: TextProviderProps) => (
  <TextColorContext.Provider value={color}>{children}</TextColorContext.Provider>
);

type ComponentProps = {
  color?: string;
  weight?: number;
  center?: boolean;
};
type StyledProps = {
  [key in keyof ComponentProps as `$${key}`]: ComponentProps[key];
};
type TextProps = Omit<React.ComponentPropsWithoutRef<typeof NativeText>, 'color'> & ComponentProps;

const create = (style: RuleSet<object>, level?: number) => {
  const Component = styled.Text<StyledProps>`
    ${style}
    color: ${({ $color }) => $color ?? theme.colors.text.default};
    ${({ $weight }) => $weight && `font-weight: ${$weight};`}
    ${({ $center }) => $center && 'text-align: center;'}
  `;

  const ForwardedTextComponent = forwardRef<TextInstance, TextProps>((props, ref) => {
    const { color, weight, center, ...rest } = props;
    const inheritedColor = useContext(TextColorContext);

    return (
      <Component
        ref={ref}
        role={level && !rest.accessibilityRole ? 'heading' : undefined}
        aria-level={rest.role || rest.accessibilityRole ? undefined : level}
        $color={color ?? inheritedColor}
        $weight={weight}
        $center={center}
        {...rest}
      />
    );
  });

  ForwardedTextComponent.displayName = 'Text';
  return ForwardedTextComponent;
};

export const Text = Object.assign(create(theme.text.M), {
  H1: create(theme.text.H1, 1),
  H2: create(theme.text.H2, 2),
  H3: create(theme.text.H3, 3),
  L: create(theme.text.L),
  M: create(theme.text.M),
  S: create(theme.text.S),
  Button: create(theme.text.button),
  Label: create(theme.text.label),
  Caption: create(theme.text.caption),
  FormLabel: create(theme.text.formLabel),
  FormPlaceholder: create(theme.text.formPlaceholder),
  FormMessage: create(theme.text.formMessage),
});

export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <Text.FormMessage role="alert" color={theme.colors.text.error}>
      {children}
    </Text.FormMessage>
  );
}
