import { type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '@repo/shared/native';
import styled from 'styled-components/native';

const Page = styled.View`
  flex-grow: 1;
  flex-shrink: 0;
  justify-content: center;
  align-items: center;
  padding: ${theme.spacing[400]};
  background-color: ${theme.colors.surface.default};
`;

const Content = styled.View`
  width: 100%;
  max-width: 480px;
  gap: ${theme.spacing[300]};
`;

// iOS adjusts the scroll view's keyboard insets. Android needs a smaller viewport.
export function KeyboardPage({ children }: { children: ReactNode }) {
  const { top } = useSafeAreaInsets();
  if (Platform.OS !== 'android') return children;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={top}>
      {children}
    </KeyboardAvoidingView>
  );
}

export const FullScreenPage = ({ children }: { children: ReactNode }) => (
  <KeyboardPage>
    <ScrollView
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexGrow: 1 }}
    >
      <Page>{children}</Page>
    </ScrollView>
  </KeyboardPage>
);

export const FullScreenPageContent = ({ children }: { children: ReactNode }) => <Content>{children}</Content>;
