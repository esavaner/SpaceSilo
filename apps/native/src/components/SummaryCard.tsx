import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Modal, ModalButtons, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import styled from 'styled-components/native';
import { CompactStack, InsetPanel, ItemDetails, Panel, Row, SecondaryText, Section, WrappingGrid } from './layout';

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

const InlineMetric = styled(Row)`
  max-width: 100%;
  gap: ${theme.spacing[100]};
`;

type SummaryMetric = [label: string, value: number | string];

export function SummaryRows({ metrics }: { metrics: SummaryMetric[] }) {
  const { i18n } = useTranslation();
  return (
    <CompactStack>
      {metrics.map(([label, value]) => (
        <Row key={label} accessible>
          <ItemDetails>
            <SecondaryText>{label}</SecondaryText>
          </ItemDetails>
          <Text.M weight={600}>{value.toLocaleString(i18n.language)}</Text.M>
        </Row>
      ))}
    </CompactStack>
  );
}

type Props = {
  title: string;
  tone?: 'success' | 'warning' | 'error';
  metrics?: SummaryMetric[];
  children?: ReactNode;
  details?: ReactNode;
  inModal?: boolean;
  plain?: boolean;
};

export function SummaryDetailsButton({
  title,
  metrics = [],
  children,
  details,
}: Pick<Props, 'title' | 'metrics' | 'children' | 'details'>) {
  const { t } = useTranslation();
  const { openModal, closeModal } = useModal();

  const showDetails = () => {
    openModal(
      <Modal closeLabel={t('close')} title={title}>
        {children}
        {metrics.length > 0 && <SummaryRows metrics={metrics} />}
        {details}
        <ModalButtons>
          <Button onPress={closeModal}>{t('close')}</Button>
        </ModalButtons>
      </Modal>
    );
  };

  return (
    <Button
      isIcon
      center
      variant="tertiary"
      size="small"
      accessibilityLabel={`${title} · ${t('details')}`}
      aria-haspopup="dialog"
      onPress={showDetails}
    >
      <Icon.Info size={20} aria-hidden />
    </Button>
  );
}

export function SummaryCard({ title, tone, metrics = [], children, details, inModal = false, plain }: Props) {
  const Container = inModal ? InsetPanel : plain ? Section : Card;
  const MetricItem = inModal ? InlineMetric : Metric;
  const Value = inModal ? Text.S : Text.L;
  const { i18n } = useTranslation();
  const colors = useThemeColors();
  const visible = inModal ? metrics : metrics.slice(0, 3);
  const hasDetails = !inModal && (metrics.length > visible.length || Boolean(details));
  const StatusIcon =
    tone === 'success'
      ? Icon.CircleCheck
      : tone === 'error'
        ? Icon.OctagonExclamationPoint
        : Icon.TriangleExclamationPoint;

  return (
    <Container>
      <Row>
        {tone && <StatusIcon size={20} color={inModal ? colors.text[tone] : colors[tone].default} aria-hidden />}
        <ItemDetails>
          {inModal ? (
            <Text.M weight={600} accessibilityRole="header">
              {title}
            </Text.M>
          ) : (
            <Text.H3>{title}</Text.H3>
          )}
        </ItemDetails>
        {hasDetails && (
          <SummaryDetailsButton title={title} metrics={metrics} details={details}>
            {children}
          </SummaryDetailsButton>
        )}
      </Row>
      {children}
      {visible.length > 0 && (
        <WrappingGrid style={inModal ? { rowGap: 4 } : undefined}>
          {visible.map(([label, value]) => (
            <MetricItem key={label} accessible>
              <Value weight={600}>{value.toLocaleString(i18n.language)}</Value>
              <SecondaryText style={inModal ? { flexShrink: 1 } : undefined}>{label}</SecondaryText>
            </MetricItem>
          ))}
        </WrappingGrid>
      )}
      {inModal && details}
    </Container>
  );
}
