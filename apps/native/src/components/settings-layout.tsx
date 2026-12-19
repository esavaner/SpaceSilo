import { Text, theme, useThemeColors, type LucideIcon } from '@repo/shared/native';
import styled from 'styled-components/native';
import { ItemDetails, Row } from './layout';

export const SettingsSections = styled.View`
  gap: ${theme.spacing[800]};
`;

export const SettingsActions = styled.View`
  align-items: flex-start;
  margin-top: ${theme.spacing[200]};
`;

export const SettingsContent = styled(SettingsSections)`
  width: 100%;
  max-width: ${theme.breakpointNumbers.sm}px;
  align-self: center;
  padding: ${theme.spacing[200]} ${theme.spacing[400]} ${theme.spacing[800]};
`;

export function SettingsHeading({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  const colors = useThemeColors();
  return (
    <Row>
      <Icon size={21} color={colors.primary.inverted} aria-hidden />
      <ItemDetails>
        <Text.H3>{title}</Text.H3>
      </ItemDetails>
    </Row>
  );
}
