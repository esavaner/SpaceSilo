import { Text, focusOutline, theme } from '@repo/shared/native';
import { useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import styled from 'styled-components/native';

export const SecondaryText = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

export const SectionHeader = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
`;

export const TitleDetails = styled.View`
  flex: 1;
  gap: ${theme.spacing[50]};
`;

export const Section = styled.View`
  gap: ${theme.spacing[300]};
`;

export const searchResultStyle = { padding: 12, marginBottom: 4 };

export const WrappingGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
`;

export const CardTarget = styled.Pressable`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
  cursor: pointer;
  &:hover,
  &:active,
  &:focus-visible {
    background-color: ${theme.colors.surface.default};
  }
  ${focusOutline('-2px')}
`;

// Measure the grid itself so the navigation drawer and scrollbars are accounted for.
// Fixed tracks keep an incomplete final row aligned with the previous rows.
export function useCardGrid(minWidth: number) {
  const [width, setWidth] = useState(0);
  const gap = parseFloat(theme.spacing[300]);
  const columns = Math.floor((width + gap) / (minWidth + gap));
  const cardWidth = columns > 1 ? Math.floor((width + gap) / columns) - gap : ('100%' as const);
  const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
  return { cardWidth, compact: width < minWidth, onLayout };
}

export const CompactStack = styled.View`
  gap: ${theme.spacing[200]};
`;

export const ActionRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

export const WrappingRow = styled(ActionRow)`
  align-items: center;
`;

export const FormActions = styled(ActionRow)`
  justify-content: flex-end;
`;

export const Panel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  background-color: ${theme.colors.surface.default};
  border-radius: ${theme.radius[200]};
`;

export const InsetPanel = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.default};
`;

export const ItemDetails = styled(TitleDetails)`
  min-width: 0;
`;

export const Row = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;
