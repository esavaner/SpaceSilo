import { BaseLayout, BaseLayoutHeading } from '@/components/base-layout';
import { getConnectionStatus } from '@/api/_client';
import { serverIcons } from '@/constants/server-icons';
import { AVAILABLE_LANGUAGES, resolveAppLanguage, setAppLanguage } from '@/i18n';
import { useServerContext } from '@/providers/ServerProvider';
import {
  Button,
  EmptyState,
  Icon,
  ListRow,
  Select,
  Text,
  theme,
  useThemeColors,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

const Section = styled.View`
  gap: ${theme.spacing[300]};
`;

const SectionHeader = styled.View`
  gap: ${theme.spacing[100]};
`;

const ServerList = styled.View`
  gap: ${theme.spacing[200]};
`;

const SectionActions = styled.View`
  align-items: flex-start;
`;

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { mode, setMode } = useThemeMode();
  const { allServers } = useServerContext();

  const serverStatus = (server: (typeof allServers)[number]) => {
    const status = t(`connections.status.${getConnectionStatus(server.client.status)}`);
    return server.disabled ? `${status} · ${t('connections.status.disabled')}` : status;
  };

  return (
    <BaseLayout
      header={
        <BaseLayoutHeading>
          <Text.H1>{t('settings.title')}</Text.H1>
          <Text.M color={theme.colors.text.secondary}>{t('settings.subtitle')}</Text.M>
        </BaseLayoutHeading>
      }
    >
      <Section>
        <Text.H2>{t('settings.appearance.title')}</Text.H2>
        <Select
          label={t('settings.appearance.theme')}
          options={THEME_MODES.map((value) => ({ value, label: t(`settings.appearance.modes.${value}`) }))}
          value={mode}
          onValueChange={(value) => setMode(value as ThemeMode)}
        />
      </Section>

      <Section>
        <Text.H2>{t('settings.language.title')}</Text.H2>
        <Select
          label={t('settings.language.label')}
          options={AVAILABLE_LANGUAGES.map((value) => ({ value, label: t(`settings.language.names.${value}`) }))}
          value={resolveAppLanguage(i18n.language)}
          onValueChange={(value) => void setAppLanguage(resolveAppLanguage(value))}
        />
      </Section>

      <Section>
        <SectionHeader>
          <Text.H2>{t('settings.servers.title')}</Text.H2>
          <Text.S color={theme.colors.text.secondary}>{t('settings.servers.description')}</Text.S>
        </SectionHeader>
        {allServers.length === 0 ? (
          <EmptyState
            description={
              <Text.S center color={theme.colors.text.secondary}>
                {t('connections.messages.none')}
              </Text.S>
            }
          />
        ) : (
          <ServerList>
            {allServers.map((server) => (
              <ListRow
                key={server.id}
                accessibilityRole="link"
                leading={serverIcons[server.type]}
                title={server.label}
                description={`${server.baseUrl} · ${serverStatus(server)}`}
                trailing={<Icon.ChevronRight color={colors.text.secondary} size={18} aria-hidden />}
                onPress={() => router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } })}
              />
            ))}
          </ServerList>
        )}
        <SectionActions>
          <Button variant="secondary" onPress={() => router.push('/connections')}>
            {t('settings.servers.manage')}
          </Button>
        </SectionActions>
      </Section>

      <Section>
        <Text.H2>{t('settings.about.title')}</Text.H2>
        <Text.S color={theme.colors.text.secondary}>
          {t('settings.about.version', { version: Constants.expoConfig?.version ?? '-' })}
        </Text.S>
      </Section>
    </BaseLayout>
  );
}
