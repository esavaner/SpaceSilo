import type { ReactNode } from 'react';
import type { ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '../config/theme';
import { Text } from './text';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const EmptyImage = require('../assets/empty.png') as number;

const Container = styled.View`
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[600]};
  border-width: ${theme.borderWeight[25]};
  border-style: dashed;
  border-color: ${theme.colors.border.default};
  border-radius: ${theme.radius[400]};
`;

const Illustration = styled.Image`
  margin-bottom: ${theme.spacing[100]};
`;

const ActionWrapper = styled.View`
  margin-top: ${theme.spacing[100]};
`;

type Props = Omit<ViewProps, 'children'> & {
  action?: ReactNode;
  description?: string;
  title?: string;
};

export const EmptyState = ({ action, description, title, ...rest }: Props) => (
  <Container {...rest}>
    <Illustration source={EmptyImage} resizeMode="contain" alt="" style={{ width: 128, height: 128 }} />
    {title ? <Text.L center>{title}</Text.L> : null}
    {description ? (
      <Text.S center color={theme.colors.text.assistive}>
        {description}
      </Text.S>
    ) : null}
    {action ? <ActionWrapper>{action}</ActionWrapper> : null}
  </Container>
);
