import { Badge, Text, theme, useThemeColors, type LucideIcon } from '@repo/shared/native';
import styled from 'styled-components/native';
import { Panel, Row } from './layout';

export const SettingsPanel = styled(Panel)`
  border-radius: ${theme.radius[400]};
  gap: ${theme.spacing[400]};
`;

export const SettingsContent = styled.View`
  gap: ${theme.spacing[400]};
  width: 100%;
  max-width: ${theme.breakpointNumbers.sm}px;
  align-self: center;
`;

export function SettingsHeading({ icon: Icon, title, count }: { icon: LucideIcon; title: string; count?: number }) {
  const colors = useThemeColors();
  return (
    <Row style={{ flexShrink: 1 }}>
      <Icon size={21} color={colors.primary.inverted} aria-hidden />
      <Text.H3 style={{ flexShrink: 1 }}>{title}</Text.H3>
      {count != null && <Badge style={{ alignSelf: 'center' }}>{count}</Badge>}
    </Row>
  );
}
