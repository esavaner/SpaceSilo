import { useState, type ReactNode } from 'react';
import styled from 'styled-components/native';
import { Icon } from '../assets/icons';
import { theme, useThemeColors } from '../config/theme';
import { Button } from './button';
import { Text } from './text';

const Note = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.tertiary.hover};
`;

const Content = styled.View`
  flex: 1;
  gap: ${theme.spacing[100]};
`;

type Props = {
  children: string;
  details?: { label: string; text: string };
};

export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Button variant="tertiary" size="small" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>
        {label}
        {expanded ? <Icon.ChevronUp size={16} aria-hidden /> : <Icon.ChevronDown size={16} aria-hidden />}
      </Button>
      {expanded && children}
    </>
  );
}

export function InfoNote({ children, details }: Props) {
  const colors = useThemeColors();
  return (
    <Note>
      <Icon.Info size={20} color={colors.primary.inverted} aria-hidden />
      <Content>
        <Text.S>{children}</Text.S>
        {details && (
          <Disclosure label={details.label}>
            <Text.S color={theme.colors.text.secondary}>{details.text}</Text.S>
          </Disclosure>
        )}
      </Content>
    </Note>
  );
}
