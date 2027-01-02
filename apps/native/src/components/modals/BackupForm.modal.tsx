import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox, Input, InputInfo, Select, Switch, Text, useModal } from '@repo/shared/native';
import { formInputActions, useInputSequence } from '../FormInput';
import { FormModal } from './Confirm.modal';
import { toast } from '@/lib/toast';
import { ApiError } from '@/api/_client';
import { SecondaryText, Section, WrappingGrid, WrappingRow } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import { shortDateFormatter, timeFormatter } from '@/utils/dates';
import { fileSize } from '@/utils/common';
import { invalidateServerQueries } from '@/utils/list-state';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  backupOption,
  backupPeriods,
  backupSettings,
  selectedBackupCategories,
  sanitizeServerKey,
  type BackupAllowance,
  MAX_BACKUP_RESERVE_MIB,
  MAX_BACKUP_RETENTION,
  type BackupResponse,
  type BackupHoldPreview,
} from '@repo/shared/common';
import { createPair, finishPair, pendingEdit, updatePair, type BackupPair } from '@/utils/backup-pairs';

const initial = { schedule: '0 2 * * *' };

type Props = { servers: ServerConnectionWithClient[]; pair?: BackupPair };

export function BackupUsage({ space }: { space: BackupAllowance }) {
  const { t } = useTranslation();
  return (
    <SecondaryText>
      {t('backups.allowance.usage', {
        committed: fileSize(space.committedBytes),
        temporary: fileSize(space.temporaryBytes),
        reserved: fileSize(space.reservedBytes),
      })}
    </SecondaryText>
  );
}

function useAllowance(destination?: ServerConnectionWithClient, sourceServerKey?: string) {
  const { t } = useTranslation();
  const [edit, setEdit] = useState<{ key: string; value: string }>();
  const key = JSON.stringify([destination?.id, sourceServerKey]);
  const preview = useQuery({
    queryKey: ['backup-space', destination?.id, sourceServerKey],
    enabled: !!destination && !!sourceServerKey,
    queryFn: () => destination!.client.backups.previewSpace({ sourceServerKey: sourceServerKey! }),
    retry: false,
    gcTime: 0,
  });
  const space = preview.data;
  const value = edit?.key === key ? edit.value : String(space?.allowanceMiB ?? '');
  const limit = value === '' ? null : Number(value);
  const shortage =
    space && limit !== null
      ? limit * 1024 * 1024 - space.committedBytes - space.temporaryBytes - (space.usableBytes ?? 0)
      : 0;
  const error = space?.uncertain
    ? t('api.backup.accounting')
    : preview.isPending
      ? t('backups.allowance.checking')
      : !space || space.usableBytes === null || preview.isError
        ? t('api.backup.spaceUnavailable')
        : !/^\d*$/.test(value) || Number(value) > MAX_BACKUP_RESERVE_MIB
          ? t('backups.reserveInvalid', { maximum: MAX_BACKUP_RESERVE_MIB })
          : shortage > 0
            ? t('api.backup.overcommitted') + ' ' + t('backups.allowance.shortfall', { size: fileSize(shortage) })
            : undefined;
  const fields = (submitted: boolean, saving: boolean, heading = true) => (
    <Section>
      {heading && <Text.M weight={600}>{t('backups.allowance.title')}</Text.M>}
      {space && space.usableBytes !== null && (
        <>
          <SecondaryText>
            {t('backups.allowance.capacity', {
              usable: fileSize(space.usableBytes),
              promised: fileSize(space.otherCommitmentsBytes),
            })}
          </SecondaryText>
          <BackupUsage space={space} />
        </>
      )}
      <Input
        label={t('backups.allowance.label')}
        value={value}
        info={t('backups.allowance.help')}
        disabled={saving}
        keyboardType="number-pad"
        onChangeText={(value) => setEdit({ key, value })}
        error={!preview.isPending && (submitted || space?.usableBytes == null || preview.isError) ? error : undefined}
      />
      {preview.isPending && <SecondaryText>{t('backups.allowance.checking')}</SecondaryText>}
    </Section>
  );
  return { limit, error, fields, refresh: preview.refetch };
}

export function BackupAllowanceModal({
  server,
  backup,
  source,
}: {
  server: ServerConnectionWithClient;
  backup: BackupResponse;
  source?: ServerConnectionWithClient;
}) {
  const { t } = useTranslation();
  const queries = useQueryClient();
  const { closeModal } = useModal();
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const allowance = useAllowance(server, backup.sourceServerKey);
  async function save() {
    setSubmitted(true);
    if (allowance.error || saving) {
      if (!saving) void allowance.refresh();
      return;
    }
    setSaving(true);
    try {
      if (source) await finishPair(source, server, backup, allowance.limit);
      else await server.client.backups.allowance(backup.id, { allowanceMiB: allowance.limit });
      toast.success('backupSaved', t(source ? 'backups.created' : 'backups.updated'));
      closeModal();
    } catch (error) {
      void allowance.refresh();
      toast.error('backupFailed', tApiErr(t, error, 'backups.saveFailed'), { description: server.label });
    } finally {
      setSaving(false);
      void queries.invalidateQueries({ queryKey: ['backups'] });
    }
  }
  return (
    <FormModal
      title={t(source ? 'backups.retryPair' : 'backups.allowance.title')}
      message={t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel })}
      confirmLabel={t(source ? 'backups.retryPair' : 'save')}
      loading={saving}
      onConfirm={save}
    >
      {allowance.fields(submitted, saving, !!source)}
    </FormModal>
  );
}

export function BackupReserveModal({ server, reserveMiB }: { server: ServerConnectionWithClient; reserveMiB: number }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const [value, setValue] = useState(String(reserveMiB));
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const invalid = !/^\d+$/.test(value) || Number(value) > MAX_BACKUP_RESERVE_MIB;

  async function save() {
    setSubmitted(true);
    if (invalid || saving) return;
    setSaving(true);
    try {
      await server.client.backups.updateReserve({ reserveMiB: Number(value) });
      void queries.invalidateQueries({ queryKey: ['backups', server.id] });
      toast.success('backupSaved', t('backups.reserveSaved'));
      closeModal();
    } catch (error) {
      toast.error('backupFailed', tApiErr(t, error, 'backups.reserveFailed'), { description: server.label });
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormModal
      title={t('backups.reserve')}
      message={t('backups.reserveHelp', { server: server.label })}
      confirmLabel={t('save')}
      loading={saving}
      onConfirm={save}
    >
      <Input
        {...formInputActions(save)}
        required
        label={t('backups.reserveLabel')}
        value={value}
        keyboardType="number-pad"
        disabled={saving}
        onChangeText={setValue}
        error={submitted && invalid ? t('backups.reserveInvalid', { maximum: MAX_BACKUP_RESERVE_MIB }) : undefined}
      />
    </FormModal>
  );
}

export function BackupHoldModal({ server, backup }: { server: ServerConnectionWithClient; backup: BackupResponse }) {
  const { t, i18n } = useTranslation();
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const [value, setValue] = useState(String(backup.holdDays));
  const [submitted, setSubmitted] = useState(false);
  const [preview, setPreview] = useState<BackupHoldPreview>();
  const [saving, setSaving] = useState(false);
  const holdDays = Number(value);
  const invalid = !/^\d+$/.test(value) || holdDays > MAX_BACKUP_RETENTION;
  const shorter = !invalid && holdDays < backup.holdDays;
  const blocked = shorter && backup.frozen;
  const day = shortDateFormatter(i18n.language);
  const time = timeFormatter(i18n.language);
  const date = (value: string) => {
    const instant = new Date(value);
    return `${day.format(instant)} · ${time.format(instant)}`;
  };
  const api = server.client.backups;

  async function save() {
    setSubmitted(true);
    if (invalid || blocked || saving) return;
    setSaving(true);
    try {
      if (shorter && !preview) {
        setPreview(await api.previewHold(backup.id, holdDays));
        return;
      }
      await api.updateHold(backup.id, { holdDays, revision: preview?.revision });
      void invalidateServerQueries(queries, server.id, ['backups', 'backup-snapshots']);
      toast.success('backupSaved', t('backups.hold.saved'));
      closeModal();
    } catch (error) {
      setPreview(undefined);
      toast.error('backupFailed', tApiErr(t, error, 'backups.hold.failed'), { description: server.label });
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormModal
      title={t('backups.hold.title')}
      message={t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel })}
      confirmLabel={t(preview ? 'backups.hold.shorten' : shorter && !blocked ? 'backups.review' : 'save')}
      destructive={!!preview}
      loading={saving}
      onCancel={preview ? () => setPreview(undefined) : undefined}
      onConfirm={save}
    >
      {preview ? (
        <>
          <Text.M>
            {t('backups.hold.review', {
              current: preview.currentDays,
              next: holdDays,
              unit: t('count.day', { count: holdDays }),
            })}
          </Text.M>
          {!preview.affected.length && <SecondaryText>{t('backups.hold.none')}</SecondaryText>}
          {preview.affected.map(({ publishedAt, holdUntil }) => (
            <SecondaryText key={publishedAt}>
              {date(publishedAt)} ·{' '}
              {holdUntil ? t('backups.hold.until', { date: date(holdUntil) }) : t('backups.hold.released')}
            </SecondaryText>
          ))}
        </>
      ) : (
        <>
          <SecondaryText>{t('backups.hold.help')}</SecondaryText>
          <WrappingRow>
            {backupPeriods.map((period) => (
              <SecondaryText key={period}>
                {t(`backups.retention.${period}`)} · {backup[period]}
              </SecondaryText>
            ))}
          </WrappingRow>
          <Input
            {...formInputActions(save)}
            required
            label={t('backups.hold.label')}
            value={value}
            keyboardType="number-pad"
            disabled={saving}
            onChangeText={setValue}
            error={
              submitted && blocked
                ? t('api.backup.frozen')
                : submitted && invalid
                  ? t('backups.reserveInvalid', { maximum: MAX_BACKUP_RETENTION })
                  : undefined
            }
          />
        </>
      )}
    </FormModal>
  );
}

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
  const serverError = (server?: ServerConnectionWithClient) => {
    if (!server) return t('form.serverRequired');
    if (!server.baseUrl.startsWith('https://')) return t('api.backup.https');
  };
  const sourceError = serverError(source);
  const destinationError = source && source === destination ? t('api.backup.sameServer') : serverError(destination);
  const allowance = useAllowance(
    !pair && !destinationError ? destination : undefined,
    source && !sourceError ? sanitizeServerKey(new URL(source.baseUrl).host) : undefined
  );
  const title = t(pair ? 'backups.edit' : 'backups.create');

  async function save() {
    setSubmitted(true);
    if (!source || !destination || sourceError || destinationError || saving) return;
    if (scheduleError || mediaError || retentionError) return;
    if (reducesRetention && !acceptPruning) return;
    if (!pair && allowance.error) {
      void allowance.refresh();
      return;
    }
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
      else await createPair(source, destination, payload, allowance.limit);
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
  const serverField = {
    required: true,
    containerStyle: { flexGrow: 1, flexBasis: 260, minWidth: 0 },
    closeLabel: t('close'),
    disabled: Boolean(pair) || saving,
  };
  return (
    <FormModal
      size="wide"
      title={title}
      message={t(reviewing ? 'backups.reviewHelp' : 'backups.createHelp')}
      confirmLabel={pair ? t('save') : title}
      loading={saving}
      onConfirm={save}
    >
      <WrappingGrid>
        <Select
          {...serverField}
          label={t('backups.source')}
          options={options}
          error={submitted ? sourceError : undefined}
          value={sourceId}
          onValueChange={(id) => {
            if (id === destinationId) setDestinationId(sourceId);
            setSourceId(id);
          }}
        />
        <Select
          {...serverField}
          label={t('backups.destination')}
          options={options.filter(({ value }) => value !== sourceId)}
          error={submitted ? destinationError : undefined}
          value={destinationId}
          onValueChange={setDestinationId}
        />
      </WrappingGrid>
      {current && <SecondaryText selectable>{t('backups.identifier', { id: current.pairId })}</SecondaryText>}
      {!pair && !sourceError && !destinationError && allowance.fields(submitted, saving)}
      {pair && submitted && (sourceError || destinationError) && (
        <InputInfo error>{sourceError || destinationError}</InputInfo>
      )}
      <Section>
        <Text.M weight={600}>{t('backups.media.title')}</Text.M>
        <Checkbox
          checked={settings.entireLibrary}
          label={t('backups.entireLibrary')}
          info={t('backups.identityHelp')}
          disabled={saving}
          onValueChange={(entireLibrary) =>
            setSettings({
              ...settings,
              entireLibrary,
              ...(entireLibrary && { copyFiles: true, copyPhotos: true, copyNotes: true }),
            })
          }
        />
        {Object.values(backupOption).map((key) => (
          <Checkbox
            key={key}
            checked={settings[key]}
            label={t(`backups.media.${key}`)}
            info={key === 'copyPhotos' ? t('backups.media.galleryHelp') : undefined}
            disabled={saving || settings.entireLibrary}
            onValueChange={(checked) => setSettings({ ...settings, [key]: checked })}
          />
        ))}
        {!settings.entireLibrary && <SecondaryText>{t('backups.partialHelp')}</SecondaryText>}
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
            error={submitted && !acceptPruning ? t('form.confirmRequired') : undefined}
            checked={acceptPruning}
            disabled={saving}
            onValueChange={setAcceptPruning}
          />
        )}
      </Section>
    </FormModal>
  );
}
