import type { ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';
import { Loader } from './loader';
import { Text } from './text';

const Container = styled.View`
  width: 100%;
  min-height: 160px;
  justify-content: center;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[600]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;

type Props = Omit<ViewProps, 'children'> & { label: string };

export const LoadingState = ({ label, ...rest }: Props) => {
  const colors = useThemeColors();

  return (
    <Container {...rest}>
      <Loader size={28} color={colors.primary.default} accessibilityLabel={label} style={{ alignSelf: 'center' }} />
      <Text.S center aria-hidden color={theme.colors.text.secondary}>
        {label}
      </Text.S>
    </Container>
  );
};
