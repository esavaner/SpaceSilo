import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Modal, ModalButtons, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import styled from 'styled-components/native';
import { CompactStack, ItemDetails, Panel, Row, SecondaryText, Section, WrappingGrid } from './layout';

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
  passThrough?: boolean;
};

export function SummaryCard({
  title,
  tone,
  metrics = [],
  children,
  details,
  inModal = false,
  plain,
  passThrough,
}: Props) {
  const Container = plain ? Section : Card;
  // A card behind the summary can own presses everywhere except the details button.
  const containerEvents = passThrough ? 'box-none' : undefined;
  const contentEvents = passThrough ? 'none' : undefined;
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { openModal, closeModal } = useModal();
  const visible = inModal ? metrics : metrics.slice(0, 3);
  const hasDetails = !inModal && (metrics.length > visible.length || Boolean(details));
  const StatusIcon =
    tone === 'success'
      ? Icon.CircleCheck
      : tone === 'error'
        ? Icon.OctagonExclamationPoint
        : Icon.TriangleExclamationPoint;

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
    <Container pointerEvents={containerEvents}>
      <Row pointerEvents={containerEvents}>
        {tone && <StatusIcon pointerEvents={contentEvents} size={20} color={colors[tone].default} aria-hidden />}
        <ItemDetails pointerEvents={contentEvents}>
          <Text.H3>{title}</Text.H3>
        </ItemDetails>
        {hasDetails && (
          <Button
            isIcon
            variant="tertiary"
            size="small"
            accessibilityLabel={`${title} · ${t('details')}`}
            aria-haspopup="dialog"
            onPress={showDetails}
          >
            <Icon.Info size={20} aria-hidden />
          </Button>
        )}
      </Row>
      {passThrough && children ? <Section pointerEvents="none">{children}</Section> : children}
      {visible.length > 0 && (
        <WrappingGrid pointerEvents={contentEvents}>
          {visible.map(([label, value]) => (
            <Metric key={label} accessible>
              <Text.L weight={600}>{value.toLocaleString(i18n.language)}</Text.L>
              <SecondaryText>{label}</SecondaryText>
            </Metric>
          ))}
        </WrappingGrid>
      )}
      {inModal && details}
    </Container>
  );
}
