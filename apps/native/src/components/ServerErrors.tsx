import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/components';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { type ServerQueryError } from '@/hooks/useServerQueries';

const Banner = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  margin-bottom: ${theme.spacing[200]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.error.muted};
  background-color: ${theme.colors.error.default};
`;

const Message = styled(Text)`
  flex: 1;
`;

export const ServerErrors = ({ errors }: { errors: ServerQueryError[] }) => {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return errors.map(({ serverId, label, refetch }) => (
    <Banner key={serverId} accessibilityRole="alert">
      <Icon.TriangleExclamationPoint size={18} color={colors.text.danger} aria-hidden />
      <Message>{t('common.messages.serverLoadFailed', { server: label })}</Message>
      <Button variant="tertiary" size="small" onPress={refetch}>
        {t('common.actions.retry')}
      </Button>
    </Banner>
  ));
};
