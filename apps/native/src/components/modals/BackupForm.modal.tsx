import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Checkbox, Input, InputInfo, Select, Switch, Text, useModal } from '@repo/shared/native';
import { useInputSequence } from '../FormInput';
import { FormModal } from './Confirm.modal';
import { toast } from '@/lib/toast';
import { ApiError } from '@/api/_client';
import { SecondaryText, Section, WrappingGrid } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  backupOption,
  backupPeriods,
  backupSettings,
  selectedBackupCategories,
  MAX_BACKUP_RETENTION,
} from '@repo/shared/common';
import { createPair, pendingEdit, updatePair, type BackupPair } from '@/utils/backup-pairs';

const initial = { schedule: '0 2 * * *' };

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
  const options = servers.map(({ id, label, baseUrl }) => ({
    value: id,
    label: `${label} (${baseUrl})`,
    content: (
      <>
        <Text.S weight={600}>{label}</Text.S>
        <SecondaryText>{baseUrl}</SecondaryText>
      </>
    ),
  }));
  const schedule = settings.schedule.trim();
  const scheduleError = !schedule || schedule === invalidSchedule;
  const mediaError = !selectedBackupCategories(settings).length;
  const invalidPeriods = backupPeriods.filter(
    (key) => !/^\d+$/.test(retention[key]) || Number(retention[key]) > MAX_BACKUP_RETENTION
  );
  const retentionError = invalidPeriods.length > 0;
  const current = pair?.outgoing;
  const reducesRetention =
    current && !retentionError && backupPeriods.some((key) => Number(retention[key]) < current[key]);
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
      toast.success('backupSaved', t(pair ? 'backups.updated' : 'backups.created'));
    } catch (error) {
      if (error instanceof ApiError && error.responseBody?.message === 'api.backupsInvalidSchedule') {
        setInvalidSchedule(schedule);
        return;
      }
      toast.error('backupFailed', tApiErr(t, error, 'backups.saveFailed'));
    } finally {
      // The first server may have accepted the change even when its peer was unavailable.
      void queries.invalidateQueries({ queryKey: ['backups'] });
      setSaving(false);
    }
    closeModal();
  }

  const input = useInputSequence(save, 1 + backupPeriods.length);
  return (
    <FormModal
      size="wide"
      title={title}
      message={t(reviewing ? 'backups.reviewHelp' : 'backups.createHelp')}
      confirmLabel={pair ? t('save') : title}
      loading={saving}
      confirmDisabled={needsHttps || (reducesRetention && !acceptPruning)}
      onConfirm={save}
    >
      <WrappingGrid>
        <Select
          required
          label={t('backups.source')}
          containerStyle={{ flexGrow: 1, flexBasis: 260, minWidth: 0 }}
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
          required
          label={t('backups.destination')}
          containerStyle={{ flexGrow: 1, flexBasis: 260, minWidth: 0 }}
          options={options.filter(({ value }) => value !== sourceId)}
          closeLabel={t('close')}
          disabled={Boolean(pair) || saving}
          value={destinationId}
          onValueChange={setDestinationId}
        />
      </WrappingGrid>
      {current && <SecondaryText selectable>{t('backups.identifier', { id: current.pairId })}</SecondaryText>}
      {needsHttps && <InputInfo error>{t('api.backup.https')}</InputInfo>}
      <Section>
        <Text.M weight={600}>{t('backups.media.title')}</Text.M>
        {Object.values(backupOption).map((key) => (
          <Checkbox
            key={key}
            checked={settings[key]}
            label={t(`backups.media.${key}`)}
            info={key === 'copyPhotos' ? t('backups.media.galleryHelp') : undefined}
            disabled={saving}
            onValueChange={(checked) => setSettings({ ...settings, [key]: checked })}
          />
        ))}
        {submitted && mediaError && <InputInfo error>{t('api.backup.media')}</InputInfo>}
      </Section>
      <Switch
        reverse
        label={t('backups.scheduled')}
        checked={settings.active}
        disabled={saving}
        onValueChange={(active) => setSettings({ ...settings, active })}
      />
      <Input
        {...input(0)}
        required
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
          {backupPeriods.map((key, index) => (
            <Input
              key={key}
              {...input(index + 1)}
              required
              error={submitted && invalidPeriods.includes(key) ? t('api.backup.invalidRetention') : undefined}
              label={t(`backups.retention.${key}`)}
              value={retention[key]}
              keyboardType="number-pad"
              wrapperStyle={{ flexGrow: 1, flexBasis: 80 }}
              disabled={saving}
              onChangeText={(value) => {
                setRetention({ ...retention, [key]: value });
                setAcceptPruning(false);
              }}
            />
          ))}
        </WrappingGrid>
        {reducesRetention && (
          <Checkbox
            required
            label={t('backups.retention.confirm')}
            checked={acceptPruning}
            disabled={saving}
            onValueChange={setAcceptPruning}
          />
        )}
      </Section>
    </FormModal>
  );
}
