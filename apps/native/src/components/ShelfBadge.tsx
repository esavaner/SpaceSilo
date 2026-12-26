import { Text, theme, type SelectOption } from '@repo/shared/native';
import styled from 'styled-components/native';
import type { ShelfListItem } from '@/hooks/useShelfList';
import { Row } from './layout';

const Tag = styled.View<{ $compact: boolean }>`
  max-width: 100%;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[150]};
  padding: ${({ $compact }) => ($compact ? theme.spacing[100] : `${theme.spacing[50]} ${theme.spacing[200]}`)};
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.default};
`;

const Marker = styled.View<{ $color: string }>`
  width: ${theme.spacing[200]};
  height: ${theme.spacing[200]};
  border-radius: ${theme.radius.full};
  background-color: ${({ $color }) => $color};
`;

type Props = {
  shelf?: Pick<ShelfListItem, 'name' | 'color' | 'personal'>;
  label?: string;
  compact?: boolean;
  wrap?: boolean;
};

export function ShelfBadge({ shelf, label = shelf?.name, compact = false, wrap = false }: Props) {
  const color = shelf?.personal ? undefined : shelf?.color;
  if (compact ? !color : !label) return null;
  return (
    <Tag $compact={compact} accessibilityLabel={compact ? label : undefined}>
      {color ? <Marker $color={color} aria-hidden /> : null}
      {!compact && (
        <Text.Caption
          numberOfLines={wrap ? undefined : 1}
          style={{ flexShrink: 1 }}
          color={theme.colors.text.secondary}
        >
          {label}
        </Text.Caption>
      )}
    </Tag>
  );
}

export function shelfOption(shelf: ShelfListItem, value: string, label: string): SelectOption {
  return {
    value,
    label,
    content: (
      <Row style={{ maxWidth: '100%' }}>
        <ShelfBadge shelf={shelf} compact />
        <Text.S style={{ flexShrink: 1 }}>{label}</Text.S>
      </Row>
    ),
  };
}
