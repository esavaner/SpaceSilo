import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import styled from 'styled-components/native';
import { CompactStack, ItemDetails, Panel, Row, SecondaryText, WrappingGrid } from './layout';

const Card = styled(Panel)`
  background-color: ${theme.colors.surface.default};
  border-radius: ${theme.radius[300]};
  gap: ${theme.spacing[300]};
`;

const Metric = styled.View`
  flex-grow: 1;
  flex-basis: 92px;
  gap: ${theme.spacing[50]};
`;

const Details = styled(CompactStack)`
  padding-top: ${theme.spacing[300]};
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.neutral.base};
`;

type Props = {
  title: string;
  tone?: 'success' | 'warning' | 'error';
  metrics?: [label: string, value: number | string][];
  children?: ReactNode;
  details?: ReactNode;
};

export function SummaryCard({ title, tone, metrics = [], children, details }: Props) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const secondary = metrics.slice(3);
  const hasDetails = secondary.length > 0 || Boolean(details);
  const StatusIcon =
    tone === 'success'
      ? Icon.CircleCheck
      : tone === 'error'
        ? Icon.OctagonExclamationPoint
        : Icon.TriangleExclamationPoint;

  return (
    <Card>
      <Row>
        {tone && <StatusIcon size={20} color={colors[tone].default} aria-hidden />}
        <ItemDetails>
          <Text.H3>{title}</Text.H3>
        </ItemDetails>
        {hasDetails && (
          <Button
            variant="tertiary"
            size="small"
            accessibilityLabel={`${title} · ${t('details')}`}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
          >
            {t('details')}
            {expanded ? <Icon.ChevronUp size={16} aria-hidden /> : <Icon.ChevronDown size={16} aria-hidden />}
          </Button>
        )}
      </Row>
      {children}
      {metrics.length > 0 && (
        <WrappingGrid>
          {metrics.slice(0, 3).map(([label, value]) => (
            <Metric key={label} accessible>
              <Text.L weight={600}>{value.toLocaleString(i18n.language)}</Text.L>
              <SecondaryText>{label}</SecondaryText>
            </Metric>
          ))}
        </WrappingGrid>
      )}
      {hasDetails && expanded && (
        <Details>
          {secondary.map(([label, value]) => (
            <SecondaryText key={label}>
              {label} · {value.toLocaleString(i18n.language)}
            </SecondaryText>
          ))}
          {details}
        </Details>
      )}
    </Card>
  );
}
