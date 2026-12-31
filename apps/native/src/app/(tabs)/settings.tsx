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
  FieldLabel,
  theme,
  useThemeColors,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const tv = isTV();
  const field = tv && Platform.OS === 'web' && { dataSet: { tvField: 'true' } };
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

  return (
    <BaseLayout title={t('nav.settings')} refresh={{ page: 'connections' }}>
      <SettingsContent style={tv && { maxWidth: theme.breakpointNumbers.md, flexDirection: 'row', flexWrap: 'wrap' }}>
        <SettingsPanel style={tv && { flex: 1 }}>
          <SettingsHeading icon={Icon.Settings} title={t('settings.appearance')} />
          <CompactStack {...field}>
            <FieldLabel label={t('settings.theme')} />
            <Tabs
              accessibilityLabel={t('settings.theme')}
              items={THEME_MODES.map((value) => ({ value, label: t(`settings.mode.${value}`) }))}
              value={mode}
              onValueChange={(value) => setMode(value as ThemeMode)}
            />
          </CompactStack>
          <Select
            label={t('settings.appLanguage')}
            options={AVAILABLE_LANGUAGES.map((value) => ({ value, label: t(`settings.languages.${value}`) }))}
            value={resolveAppLanguage(i18n.language)}
            onValueChange={(value) => void setAppLanguage(resolveAppLanguage(value))}
            closeLabel={t('close')}
          />
        </SettingsPanel>

        <SettingsPanel style={tv && { flex: 1 }}>
          <SettingsHeading icon={Icon.Image} title={t('nav.viewer')} />
          <CompactStack {...field}>
            <ShowOriginalsSwitch reverse info={t('settings.viewer')} />
          </CompactStack>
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
        </SettingsPanel>

        {!tv && (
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
        )}

        <SettingsPanel style={tv && { width: '100%', flexDirection: 'row', alignItems: 'center' }}>
          <SettingsHeading icon={Icon.Info} title={t('settings.about')} />
          <SecondaryText>{`${t('settings.version')} ${Constants.expoConfig?.version ?? '—'}`}</SecondaryText>
        </SettingsPanel>
      </SettingsContent>
    </BaseLayout>
  );
}
