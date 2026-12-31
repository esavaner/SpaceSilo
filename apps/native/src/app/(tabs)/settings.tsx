import { CompactStack, FormActions, SecondaryText } from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsPanel } from '@/components/settings-layout';
import { BaseLayout } from '@/components/base-layout';
import { getConnectionStatus } from '@/api/_client';
import { ServerLogo } from '@/components/general/server-logo';
import { ShowOriginalsSwitch } from '@/components/media/ShowOriginalsSwitch';
import { AVAILABLE_LANGUAGES, resolveAppLanguage, setAppLanguage } from '@/i18n';
import { useServerContext } from '@/providers/ServerProvider';
import { isTV } from '@/tv';
import { SLIDESHOW_DURATION_OPTIONS } from '@/utils/viewer-slideshow';
import { getSlideshowDurationSeconds, setSlideshowDurationSeconds } from '@/utils/viewer-slideshow-settings';
import {
  Button,
  EmptyState,
  Icon,
  ListRow,
  Select,
  Tabs,
  TVFocusGroup,
  FieldLabel,
  theme,
  useThemeColors,
  useThemeMode,
  type LucideIcon,
  type ThemeMode,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

type TvSection = { label: string; value: string; icon: LucideIcon; content: ReactNode };

function TvSettings({ sections }: { sections: TvSection[] }) {
  const { t } = useTranslation();
  const [active, setActive] = useState(sections[0].value);
  const current = sections.find((section) => section.value === active)!;

  return (
    <BaseLayout title={t('nav.settings')}>
      <SettingsContent style={{ maxWidth: theme.breakpointNumbers.md, flexDirection: 'row', gap: 24 }}>
        <TVFocusGroup style={{ width: '30%' }}>
          <Tabs
            orientation="vertical"
            accessibilityLabel={t('nav.settings')}
            items={sections}
            value={active}
            onValueChange={setActive}
            {...(Platform.OS === 'web' && { dataSet: { tvField: 'true' } })}
          />
        </TVFocusGroup>
        <TVFocusGroup style={{ flex: 1 }}>
          <SettingsPanel key={active} style={{ gap: 24, padding: 24 }}>
            <SettingsHeading icon={current.icon} title={current.label} />
            {current.content}
          </SettingsPanel>
        </TVFocusGroup>
      </SettingsContent>
    </BaseLayout>
  );
}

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
      toast.error('settingsSaveFailed', t('settings.saveFailed'));
    }
  };

  const serverStatus = (server: (typeof allServers)[number]) => {
    return t(`connections.status.${getConnectionStatus(server.client.status, server.client.serverDisabled)}`);
  };

  const themeOptions = THEME_MODES.map((value) => ({ value, label: t(`settings.mode.${value}`) }));
  const changeTheme = (value: string) => setMode(value as ThemeMode);
  const language = (
    <Select
      label={t('settings.appLanguage')}
      options={AVAILABLE_LANGUAGES.map((value) => ({ value, label: t(`settings.languages.${value}`) }))}
      value={resolveAppLanguage(i18n.language)}
      onValueChange={(value) => void setAppLanguage(resolveAppLanguage(value))}
      closeLabel={t('close')}
    />
  );
  const viewer = (
    <>
      <ShowOriginalsSwitch reverse info={t('settings.viewer')} />
      <Select
        label={t('settings.duration')}
        options={SLIDESHOW_DURATION_OPTIONS.map((seconds) => ({
          value: String(seconds),
          label: `${seconds} ${t('settings.seconds')}`,
        }))}
        value={String(slideshowDuration)}
        onValueChange={(value) => void handleSlideshowDurationChange(value)}
        closeLabel={t('close')}
      />
    </>
  );
  const version = <SecondaryText>{`${t('settings.version')} ${Constants.expoConfig?.version ?? '—'}`}</SecondaryText>;

  if (isTV()) {
    return (
      <TvSettings
        sections={[
          {
            label: t('settings.appearance'),
            value: 'appearance',
            icon: Icon.Settings,
            content: (
              <Select
                label={t('settings.theme')}
                options={themeOptions}
                value={mode}
                onValueChange={changeTheme}
                closeLabel={t('close')}
              />
            ),
          },
          { label: t('settings.language'), value: 'language', icon: Icon.Languages, content: language },
          { label: t('nav.viewer'), value: 'viewer', icon: Icon.Image, content: viewer },
          { label: t('settings.about'), value: 'about', icon: Icon.Info, content: version },
        ]}
      />
    );
  }

  return (
    <BaseLayout title={t('nav.settings')} refresh={{ page: 'connections' }}>
      <SettingsContent>
        <SettingsPanel>
          <SettingsHeading icon={Icon.Settings} title={t('settings.appearance')} />
          <CompactStack>
            <FieldLabel label={t('settings.theme')} />
            <Tabs
              accessibilityLabel={t('settings.theme')}
              items={themeOptions}
              value={mode}
              onValueChange={changeTheme}
            />
          </CompactStack>
          {language}
        </SettingsPanel>

        <SettingsPanel>
          <SettingsHeading icon={Icon.Image} title={t('nav.viewer')} />
          {viewer}
        </SettingsPanel>

        <SettingsPanel>
          <SettingsHeading icon={Icon.DatabaseBackup} title={t('limits.title')} />
          {allServers.length === 0 && <EmptyState compact description={t('connections.empty')} />}
          {allServers.map((server) => (
            <ListRow
              padded={false}
              key={server.id}
              accessibilityRole="link"
              leading={<ServerLogo />}
              title={server.label}
              description={`${server.baseUrl} · ${serverStatus(server)}`}
              trailing={<Icon.ChevronRight color={colors.text.secondary} size={18} aria-hidden />}
              onPress={() => router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } })}
            />
          ))}
          <FormActions>
            <Button variant="secondary" onPress={() => router.push('/connections')}>
              <Icon.Settings size={18} aria-hidden />
              {t('settings.manage')}
            </Button>
          </FormActions>
        </SettingsPanel>

        <SettingsPanel>
          <SettingsHeading icon={Icon.Info} title={t('settings.about')} />
          {version}
        </SettingsPanel>
      </SettingsContent>
    </BaseLayout>
  );
}
