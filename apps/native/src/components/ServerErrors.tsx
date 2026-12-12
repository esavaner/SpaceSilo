import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { type ServerQueryError } from '@/hooks/useServerQueries';
import { isServerDisabledError } from '@/api/_client';

const Banner = styled.View`
  width: 100%;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.error.default};
  background-color: ${theme.colors.error.default};
`;

const Message = styled(Text)`
  flex: 1;
`;

export const ServerErrors = ({ errors }: { errors: ServerQueryError[] }) => {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return errors.map(({ serverId, label, error, refetch }) => {
    const serverDisabled = isServerDisabledError(error);
    return (
      <Banner key={serverId} accessibilityRole="alert">
        <Icon.TriangleExclamationPoint color={colors.text.light} size={18} aria-hidden />
        <Message color={colors.text.light}>
          {t(serverDisabled ? 'common.messages.serverDisabled' : 'common.messages.serverLoadFailed', { server: label })}
        </Message>
        <Button variant="tertiary" size="small" onPress={refetch}>
          {t('common.actions.retry')}
        </Button>
      </Banner>
    );
  });
};
