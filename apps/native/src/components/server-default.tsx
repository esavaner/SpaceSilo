import { useServerContext, type ServerConnection } from '@/providers/ServerProvider';
import { ConnectionStatus } from '@/api/_client';
import { ItemDetails, SecondaryText, WrappingRow } from '@/components/layout';
import { Badge, Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const NameRow = styled.View`
  flex-direction: row;
  align-items: center;
  flex-shrink: 1;
  min-width: 0;
  gap: ${theme.spacing[100]};
`;

export function ServerSummary({
  server,
  status,
  heading,
}: {
  server: ServerConnection;
  status: ConnectionStatus;
  heading?: boolean;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { defaultServer } = useServerContext();
  const isDefault = server.id === defaultServer?.id;
  const Name = heading ? Text.H2 : Text.L;

  return (
    <>
      <ItemDetails pointerEvents={heading ? 'auto' : 'none'} aria-hidden={!heading}>
        <WrappingRow>
          <NameRow>
            <Name
              style={{ flexShrink: 1 }}
              accessibilityLabel={isDefault ? t('nav.defaultServer', { server: server.label }) : server.label}
            >
              {server.label}
            </Name>
            {isDefault && <Icon.Star size={heading ? 20 : 16} color={colors.primary.default} aria-hidden />}
          </NameRow>
          <Badge
            style={{ alignSelf: 'center' }}
            size="sm"
            variant={status === ConnectionStatus.ONLINE ? 'success' : 'warning'}
          >
            {t(`connections.status.${status}`)}
          </Badge>
        </WrappingRow>
        <SecondaryText selectable={heading}>{server.baseUrl}</SecondaryText>
      </ItemDetails>
      {!isDefault && <SetDefaultServerButton server={server} />}
    </>
  );
}

function SetDefaultServerButton({ server }: { server: ServerConnection }) {
  const { t } = useTranslation();
  const { setDefaultServer } = useServerContext();

  const label = t('connections.setDefault', { server: server.label });
  const handlePress = async () => {
    try {
      await setDefaultServer(server.id);
      toast.success(t('connections.defaultServerSaved', { server: server.label }));
    } catch {
      toast.error(t('connections.defaultServerFailed'));
    }
  };

  return (
    <Button isIcon variant="tertiary" accessibilityLabel={label} title={label} onPress={handlePress}>
      <Icon.Star size={18} fill="none" aria-hidden />
    </Button>
  );
}
