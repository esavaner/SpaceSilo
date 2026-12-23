import { useContext, type ReactNode } from 'react';
import { useWindowDimensions, type ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '../config/theme';
import { ModalRegion } from './component-utils';
import { Text } from './text';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const EmptyImage = require('../assets/empty.png') as number;

const Container = styled.View<{ $compact: boolean }>`
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${({ $compact }) => ($compact ? theme.spacing[400] : theme.spacing[800])} ${theme.spacing[400]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $compact }) => ($compact ? theme.colors.surface.default : 'transparent')};
`;

const Illustration = styled.Image`
  margin-bottom: ${theme.spacing[100]};
`;

const ActionWrapper = styled.View`
  max-width: 100%;
  margin-top: ${theme.spacing[200]};
`;

type Props = Omit<ViewProps, 'children'> & {
  action?: ReactNode;
  description?: string;
  title?: string;
};

export const EmptyState = ({ action, description, title, ...rest }: Props) => {
  const { height } = useWindowDimensions();
  const compact = useContext(ModalRegion) === 'body';
  const size = height < 600 ? 64 : 104;
  return (
    <Container $compact={compact} {...rest}>
      {!compact && height >= 400 && (
        <Illustration source={EmptyImage} resizeMode="contain" alt="" style={{ width: size, height: size }} />
      )}
      {title ? (
        <Text.M center weight={600}>
          {title}
        </Text.M>
      ) : null}
      {description ? (
        <Text.S center color={theme.colors.text.secondary} style={{ maxWidth: 420 }}>
          {description}
        </Text.S>
      ) : null}
      {action ? <ActionWrapper>{action}</ActionWrapper> : null}
    </Container>
  );
};
