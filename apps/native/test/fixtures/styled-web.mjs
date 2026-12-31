import { vi } from 'vitest';

// Render the controls against RN Web without a browser stylesheet.
vi.mock('styled-components/native', async (importOriginal) => {
  const { css, createTheme } = await importOriginal();
  const { Pressable, Text, TextInput, View } = await import('react-native-web');
  const styled = (component) => () => component;
  styled.Pressable = styled(Pressable);
  styled.Text = styled(Text);
  styled.View = styled(View);
  styled.View.attrs = () => styled.View;
  styled.TextInput = styled(TextInput);
  return { default: styled, css, createTheme };
});
