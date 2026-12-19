import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Checkbox,
  Input,
  InputInfo,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Switch,
  Text,
  useModal,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { ApiError } from '@/api/_client';
import { SecondaryText, Section, WrappingGrid } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { backupSettings, createPair, pendingEdit, updatePair, type BackupPair } from '@/utils/backup-pairs';

const periods = ['daily', 'weekly', 'monthly'] as const;
const initial = {
  schedule: '0 2 * * *',
  copyPhotos: false,
  copyFiles: false,
  copyNotes: false,
  active: true,
  daily: 7,
  weekly: 4,
  monthly: 12,
};

type Props = { servers: ServerConnectionWithClient[]; pair?: BackupPair };

export function BackupFormModal({ servers, pair }: Props) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const reviewing = pair && pendingEdit(pair);
  const previous = reviewing ? pair.incoming : pair?.outgoing;
  const [settings, setSettings] = useState(() => backupSettings(previous ?? initial));
  const [retention, setRetention] = useState({
    daily: String(settings.daily),
    weekly: String(settings.weekly),
    monthly: String(settings.monthly),
  });
  const [acceptPruning, setAcceptPruning] = useState(false);
  const [sourceId, setSourceId] = useState(pair?.source?.id ?? servers[0]?.id);
  const [destinationId, setDestinationId] = useState(pair?.destination?.id ?? servers[1]?.id);
  const [invalidSchedule, setInvalidSchedule] = useState<string>();
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const source = servers.find(({ id }) => id === sourceId);
  const destination = servers.find(({ id }) => id === destinationId);
  const options = servers.map(({ id, label, baseUrl }) => ({ value: id, label: `${label} (${baseUrl})` }));
  const schedule = settings.schedule.trim();
  const scheduleError = !schedule || schedule === invalidSchedule;
  const mediaError = !settings.copyFiles && !settings.copyPhotos && !settings.copyNotes;
  const retentionError = periods.some((key) => !/^\d+$/.test(retention[key]) || Number(retention[key]) > 365);
  const current = pair?.outgoing;
  const reducesRetention = current && !retentionError && periods.some((key) => Number(retention[key]) < current[key]);
  const needsHttps = !source?.baseUrl.startsWith('https://') || !destination?.baseUrl.startsWith('https://');
  const title = t(pair ? 'backups.edit' : 'backups.create');

  async function save() {
    setSubmitted(true);
    if (!source || !destination || scheduleError || mediaError || retentionError || needsHttps || saving) return;
    if (reducesRetention && !acceptPruning) return;
    setSaving(true);
    const payload = {
      ...settings,
      schedule,
      daily: Number(retention.daily),
      weekly: Number(retention.weekly),
      monthly: Number(retention.monthly),
    };
    try {
      if (pair) await updatePair(pair, payload);
      else await createPair(source, destination, payload);
      toast.success(t(pair ? 'backups.updated' : 'backups.created'));
    } catch (error) {
      if (error instanceof ApiError && error.responseBody?.message === 'api.backupsInvalidSchedule') {
        setInvalidSchedule(schedule);
        return;
      }
      toast.error(tApiErr(t, error, 'backups.saveFailed'));
    } finally {
      // The first server may have accepted the change even when its peer was unavailable.
      void queries.invalidateQueries({ queryKey: ['backups'] });
      setSaving(false);
    }
    closeModal();
  }

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title} disableClickOutside={saving}>
      <ModalTitle>{title}</ModalTitle>
      <SecondaryText>{t(reviewing ? 'backups.reviewHelp' : 'backups.createHelp')}</SecondaryText>
      <Select
        label={t('backups.source')}
        options={options}
        closeLabel={t('close')}
        disabled={Boolean(pair) || saving}
        value={sourceId}
        onValueChange={(id) => {
          if (id === destinationId) setDestinationId(sourceId);
          setSourceId(id);
        }}
      />
      <Select
        label={t('backups.destination')}
        options={options.filter(({ value }) => value !== sourceId)}
        closeLabel={t('close')}
        disabled={Boolean(pair) || saving}
        value={destinationId}
        onValueChange={setDestinationId}
      />
      {needsHttps && <InputInfo error>{t('api.backup.https')}</InputInfo>}
      <Section>
        <Text.M weight={600}>{t('backups.media.title')}</Text.M>
        {(['copyPhotos', 'copyFiles', 'copyNotes'] as const).map((key) => (
          <Checkbox
            key={key}
            checked={settings[key]}
            label={t(`backups.media.${key}`)}
            disabled={saving}
            onValueChange={(checked) => setSettings({ ...settings, [key]: checked })}
          />
        ))}
        {submitted && mediaError && <InputInfo error>{t('api.backup.media')}</InputInfo>}
      </Section>
      <Switch
        label={t('backups.scheduled')}
        checked={settings.active}
        disabled={saving}
        onValueChange={(active) => setSettings({ ...settings, active })}
      />
      <Input
        label={t('schedule')}
        value={settings.schedule}
        autoCapitalize="none"
        autoCorrect={false}
        disabled={saving}
        placeholder={initial.schedule}
        info={t('backups.scheduleHelp')}
        onChangeText={(value) => setSettings({ ...settings, schedule: value })}
        error={submitted && scheduleError ? t('api.backup.schedule') : undefined}
      />
      <Section>
        <Text.M weight={600}>{t('backups.retention.title')}</Text.M>
        <SecondaryText>{t('backups.retention.help')}</SecondaryText>
        <WrappingGrid>
          {periods.map((key) => (
            <Input
              key={key}
              label={t(`backups.retention.${key}`)}
              value={retention[key]}
              keyboardType="number-pad"
              wrapperStyle={{ flex: 1, minWidth: 75 }}
              disabled={saving}
              onChangeText={(value) => {
                setRetention({ ...retention, [key]: value });
                setAcceptPruning(false);
              }}
            />
          ))}
        </WrappingGrid>
        {submitted && retentionError && <InputInfo error>{t('api.backup.invalidRetention')}</InputInfo>}
        {reducesRetention && (
          <Checkbox
            label={t('backups.retention.confirm')}
            checked={acceptPruning}
            disabled={saving}
            onValueChange={setAcceptPruning}
          />
        )}
      </Section>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={saving}>
          {t('cancel')}
        </Button>
        <Button onPress={save} loading={saving} disabled={needsHttps || (reducesRetention && !acceptPruning)}>
          {pair ? t('save') : title}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
