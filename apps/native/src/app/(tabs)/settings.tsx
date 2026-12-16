import { ItemDetails, SecondaryText, Section } from '@/components/layout';
import { SettingsContent, SettingsHeader, SettingsHeading } from '@/components/settings-layout';
import { BaseLayout } from '@/components/base-layout';
import { getConnectionStatus } from '@/api/_client';
import { ServerLogo } from '@/components/general/server-logo';
import { AVAILABLE_LANGUAGES, resolveAppLanguage, setAppLanguage } from '@/i18n';
import { useServerContext } from '@/providers/ServerProvider';
import { SLIDESHOW_DURATION_OPTIONS } from '@/utils/viewer-slideshow';
import { getSlideshowDurationSeconds, setSlideshowDurationSeconds } from '@/utils/viewer-slideshow-settings';
import {
  Button,
  Icon,
  ListRow,
  Select,
  Tabs,
  Text,
  useThemeColors,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { mode, setMode } = useThemeMode();
  const { allServers } = useServerContext();
  const [slideshowDuration, setSlideshowDuration] = useState(getSlideshowDurationSeconds);

  const handleSlideshowDurationChange = async (value: string) => {
    const previous = slideshowDuration;
    const next = Number(value);
    setSlideshowDuration(next);
    try {
      await setSlideshowDurationSeconds(next);
    } catch (error) {
      console.error('Failed to save slideshow duration', error);
      setSlideshowDuration(previous);
      toast.error(t('settings.saveFailed'));
    }
  };

  const serverStatus = (server: (typeof allServers)[number]) => {
    return t(`connections.status.${getConnectionStatus(server.client.status, server.client.serverDisabled)}`);
  };

  return (
    <BaseLayout
      refresh={{ page: 'connections' }}
      header={(refreshButton) => (
        <SettingsHeader>
          <ItemDetails>
            <Text.H2>{t('nav.settings')}</Text.H2>
          </ItemDetails>
          {refreshButton}
        </SettingsHeader>
      )}
    >
      <SettingsContent>
        <Section>
          <SettingsHeading icon={Icon.Settings} title={t('settings.appearance')} />
          <Tabs
            style={{ borderWidth: 0 }}
            accessibilityLabel={t('settings.theme')}
            items={THEME_MODES.map((value) => ({ value, label: t(`settings.mode.${value}`) }))}
            value={mode}
            onValueChange={(value) => setMode(value as ThemeMode)}
          />
          <Select
            filled
            label={t('settings.appLanguage')}
            options={AVAILABLE_LANGUAGES.map((value) => ({ value, label: t(`settings.languages.${value}`) }))}
            value={resolveAppLanguage(i18n.language)}
            onValueChange={(value) => void setAppLanguage(resolveAppLanguage(value))}
            closeLabel={t('close')}
          />
        </Section>

        <Section>
          <SettingsHeading icon={Icon.Image} title={t('nav.viewer')} />
          <Select
            filled
            label={t('settings.duration')}
            options={SLIDESHOW_DURATION_OPTIONS.map((seconds) => ({
              value: String(seconds),
              label: `${seconds} ${t('settings.seconds')}`,
            }))}
            value={String(slideshowDuration)}
            onValueChange={(value) => void handleSlideshowDurationChange(value)}
            closeLabel={t('close')}
          />
          <SecondaryText>{t('settings.viewer')}</SecondaryText>
        </Section>

        <Section>
          <SettingsHeading icon={Icon.DatabaseBackup} title={t('limits.title')} />
          {allServers.map((server) => (
            <ListRow
              bordered={false}
              key={server.id}
              accessibilityRole="link"
              leading={<ServerLogo />}
              title={server.label}
              description={`${server.baseUrl} · ${serverStatus(server)}`}
              trailing={<Icon.ChevronRight color={colors.text.secondary} size={18} aria-hidden />}
              onPress={() => router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } })}
            />
          ))}
          <Button variant="tertiary" onPress={() => router.push('/connections')}>
            <Icon.Settings size={18} aria-hidden />
            {t('settings.manage')}
          </Button>
        </Section>

        <Section>
          <SettingsHeading icon={Icon.Info} title={t('settings.about')} />
          <SecondaryText>{`${t('settings.version')} ${Constants.expoConfig?.version ?? '—'}`}</SecondaryText>
        </Section>
      </SettingsContent>
    </BaseLayout>
  );
}
