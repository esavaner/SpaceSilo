import { type ReactNode } from 'react';
import { theme } from '@repo/shared/components';
import styled from 'styled-components/native';

const Page = styled.View`
  flex: 1;
  justify-content: center;
  align-items: center;
  padding: ${theme.spacing[600]};
  background-color: ${theme.colors.surface.default};
`;

const Content = styled.View`
  width: 100%;
  max-width: 520px;
  gap: ${theme.spacing[300]};
`;

export const FullScreenPage = ({ children }: { children: ReactNode }) => <Page>{children}</Page>;

export const FullScreenPageContent = ({ children }: { children: ReactNode }) => <Content>{children}</Content>;
