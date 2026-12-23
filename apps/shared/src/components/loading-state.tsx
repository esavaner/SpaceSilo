import { useContext } from 'react';
import type { ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';
import { Loader } from './loader';
import { ModalRegion } from './component-utils';
import { Text } from './text';

const Container = styled.View<{ $compact: boolean }>`
  width: 100%;
  min-height: ${({ $compact }) => ($compact ? '96px' : '160px')};
  justify-content: center;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[600]};
`;

type Props = Omit<ViewProps, 'children'> & { label: string };

export const LoadingState = ({ label, ...rest }: Props) => {
  const colors = useThemeColors();
  const compact = useContext(ModalRegion) === 'body';

  return (
    <Container $compact={compact} {...rest}>
      <Loader size={28} color={colors.primary.default} accessibilityLabel={label} style={{ alignSelf: 'center' }} />
      <Text.S center aria-hidden color={theme.colors.text.secondary}>
        {label}
      </Text.S>
    </Container>
  );
};
