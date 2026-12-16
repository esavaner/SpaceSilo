import { useServerContext, type ServerConnection } from '@/providers/ServerProvider';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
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

export function ServerName({ server, heading }: { server: ServerConnection; heading?: boolean }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { defaultServer } = useServerContext();
  const isDefault = server.id === defaultServer?.id;
  const Name = heading ? Text.H2 : Text.L;

  return (
    <NameRow>
      <Name
        style={{ flexShrink: 1 }}
        accessibilityLabel={isDefault ? t('nav.defaultServer', { server: server.label }) : server.label}
      >
        {server.label}
      </Name>
      {isDefault && <Icon.Star size={heading ? 20 : 16} color={colors.primary.default} aria-hidden />}
    </NameRow>
  );
}

export function SetDefaultServerButton({ server }: { server: ServerConnection }) {
  const { t } = useTranslation();
  const { defaultServer, setDefaultServer } = useServerContext();
  if (server.id === defaultServer?.id) return null;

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
