import { Text, theme } from '@repo/shared/native';
import styled from 'styled-components/native';

const Mark = styled.View<{ $color?: string | null }>`
  flex-shrink: 0;
  padding: ${theme.spacing[50]} ${theme.spacing[150]};
  border-radius: ${theme.radius[100]};
  background-color: ${theme.colors.overlay};
  border-left-width: ${({ $color }) => ($color ? theme.borderWeight[100] : '0px')};
  border-left-color: ${({ $color }) => $color ?? 'transparent'};
`;

export function SourceMark({ mark, color }: { mark: string; color?: string | null }) {
  return (
    <Mark $color={color} aria-hidden>
      <Text.Caption weight={700} color={theme.colors.text.light} numberOfLines={1}>
        {mark}
      </Text.Caption>
    </Mark>
  );
}
