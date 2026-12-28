import { useContext, type ReactNode } from 'react';
import { useWindowDimensions, type ImageSourcePropType, type ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '../config/theme';
import { ModalRegion } from './component-utils';
import { Text } from './text';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const EmptyImage = require('../assets/empty.png') as number;

const Container = styled.View<{ $compact: boolean }>`
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[200]};
  padding: ${({ $compact }) => ($compact ? theme.spacing[400] : theme.spacing[800])} ${theme.spacing[400]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $compact }) => ($compact ? theme.colors.surface.default : 'transparent')};
`;

const Illustration = styled.Image`
  max-width: 100%;
  margin-bottom: ${theme.spacing[100]};
`;

const ActionWrapper = styled.View`
  max-width: 100%;
  margin-top: ${theme.spacing[200]};
`;

type Props = Omit<ViewProps, 'children'> & {
  action?: ReactNode;
  compact?: boolean;
  description?: string;
  illustration?: ImageSourcePropType;
  title?: string;
};

export const EmptyState = ({
  action,
  compact: inline,
  description,
  illustration = EmptyImage,
  style,
  title,
  ...rest
}: Props) => {
  const { height } = useWindowDimensions();
  const compact = useContext(ModalRegion) === 'body' || !!inline;
  const size = Math.min(160, Math.round(height * 0.19));
  return (
    <Container $compact={compact} style={[!compact && { minHeight: height * 0.55 }, style]} {...rest}>
      {!compact && height >= 400 && (
        <Illustration
          source={illustration}
          resizeMode="contain"
          alt=""
          accessible={false}
          style={{ width: size, height: size }}
        />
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
