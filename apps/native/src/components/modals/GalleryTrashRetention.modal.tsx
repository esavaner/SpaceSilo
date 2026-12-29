import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_TRASH_RETENTION_DAYS } from '@repo/shared/common';
import { Checkbox, Input, Switch, Text, theme, useModal } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tApiErr } from '@/i18n/translate';
import { toast } from '@/lib/toast';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { formInputActions } from '../FormInput';
import { FormModal } from './Confirm.modal';

export function GalleryTrashRetentionModal({
  current,
  server,
}: {
  current: number | null;
  server: ServerConnectionWithClient;
}) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: (days: number | null) => server.client.trash.updateRetention({ days }),
    onSuccess: (retention) => {
      queryClient.setQueryData(['trash-retention', server.id], retention);
      void queryClient.invalidateQueries({ queryKey: ['trash', server.id, 'photos'] });
      closeModal();
      toast.success('limitsSaved', t('limits.saved'));
    },
    onError: (error) => toast.error('limitsSaveFailed', tApiErr(t, error, 'limits.saveFailed')),
  });
  const [enabled, setEnabled] = useState(!!current);
  const [days, setDays] = useState(String(current ?? 30));
  const [confirmed, setConfirmed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const next = enabled ? Number(days) : null;
  const invalid = next !== null && (!/^\d+$/.test(days) || next < 1 || next > MAX_TRASH_RETENTION_DAYS);
  const shortens = !invalid && next !== null && (current === null || next < current);

  const unchanged = submitted && next === current ? t('form.noChanges') : undefined;
  const save = () => {
    setSubmitted(true);
    if (invalid || next === current || (shortens && !confirmed) || isPending) return;
    mutate(next);
  };

  return (
    <FormModal
      title={t('trash.expiry.title')}
      message={t('trash.expiry.scope', { server: server.label })}
      confirmLabel={t('save')}
      destructive={shortens}
      loading={isPending}
      onConfirm={save}
    >
      <Switch
        reverse
        label={t('trash.expiry.enable')}
        checked={enabled}
        error={!enabled ? unchanged : undefined}
        disabled={isPending}
        onValueChange={(value) => {
          setEnabled(value);
          setConfirmed(false);
        }}
      />
      {enabled && (
        <>
          <Input
            required
            label={t('trash.expiry.days')}
            info={t('trash.expiry.help')}
            {...formInputActions(save)}
            keyboardType="number-pad"
            value={days}
            disabled={isPending}
            error={submitted && invalid ? t('trash.expiry.invalid', { max: MAX_TRASH_RETENTION_DAYS }) : unchanged}
            onChangeText={(value) => {
              setDays(value);
              setConfirmed(false);
            }}
          />
          <Text.S color={theme.colors.error.default}>{t('trash.expiry.warning')}</Text.S>
          {shortens && (
            <Checkbox
              required
              label={t('trash.expiry.confirm')}
              error={submitted && !confirmed ? t('form.confirmRequired') : undefined}
              checked={confirmed}
              disabled={isPending}
              onValueChange={setConfirmed}
            />
          )}
        </>
      )}
    </FormModal>
  );
}
