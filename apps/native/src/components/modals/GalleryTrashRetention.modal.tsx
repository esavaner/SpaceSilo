import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_TRASH_RETENTION_DAYS } from '@repo/shared/common';
import { Checkbox, Input, Switch, Text, theme, useModal } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tApiErr } from '@/i18n/translate';
import { toast } from '@/lib/toast';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { SecondaryText } from '../layout';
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
      void queryClient.invalidateQueries({ queryKey: ['trash', server.id] });
      closeModal();
      toast.success('limitsSaved', t('limits.saved'));
    },
    onError: (error) => toast.error('limitsSaveFailed', tApiErr(t, error, 'limits.saveFailed')),
  });
  const [enabled, setEnabled] = useState(!!current);
  const [days, setDays] = useState(String(current ?? 30));
  const [confirmed, setConfirmed] = useState(false);
  const next = enabled ? Number(days) : null;
  const invalid = enabled && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > MAX_TRASH_RETENTION_DAYS);
  const shortens = next !== null && (current === null || next < current);

  return (
    <FormModal
      title={t('trash.expiry.title')}
      message={t('trash.expiry.scope', { server: server.label })}
      confirmLabel={t('save')}
      confirmDisabled={invalid || next === current || (shortens && !confirmed)}
      destructive={shortens}
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => mutate(next)}
    >
      <Switch
        reverse
        label={t('trash.expiry.enable')}
        checked={enabled}
        disabled={isPending}
        onValueChange={(value) => {
          setEnabled(value);
          setConfirmed(false);
        }}
      />
      {enabled && (
        <>
          <Input
            label={t('trash.expiry.days')}
            keyboardType="number-pad"
            value={days}
            disabled={isPending}
            error={invalid ? t('trash.expiry.invalid', { max: MAX_TRASH_RETENTION_DAYS }) : undefined}
            onChangeText={(value) => {
              setDays(value);
              setConfirmed(false);
            }}
          />
          <SecondaryText>{t('trash.expiry.help')}</SecondaryText>
          <Text.S color={theme.colors.error.default}>{t('trash.expiry.warning')}</Text.S>
          {shortens && (
            <Checkbox
              label={t('trash.expiry.confirm')}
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
