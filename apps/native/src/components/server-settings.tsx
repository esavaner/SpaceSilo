import { yupResolver } from '@hookform/resolvers/yup';
import { Button, Input, Text, theme } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import * as yup from 'yup';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

const MEBIBYTE = 1024 * 1024;
const MAX_MEBIBYTES = Math.floor(Number.MAX_SAFE_INTEGER / MEBIBYTE);

const Panel = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const Actions = styled.View`
  align-items: flex-start;
`;

type SettingsForm = {
  serverName: string;
  maxUploadSizeMb: string;
};

export const ServerSettings = ({ server }: { server: ServerConnectionWithClient }) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const queryKey = ['server-settings', server.id] as const;
  const { data, isPending, isError } = useQuery({
    queryKey,
    queryFn: () => server.client.settings.get(),
  });
  const schema = yup.object({
    serverName: yup.string().trim().required(t('errors.serverNameRequired')),
    maxUploadSizeMb: yup
      .string()
      .required(t('connections.details.serverSettings.validation.required'))
      .matches(/^\d+$/, t('connections.details.serverSettings.validation.integer'))
      .test(
        'positive',
        t('connections.details.serverSettings.validation.positive'),
        (value) => Number(value) > 0
      )
      .test(
        'safe',
        t('connections.details.serverSettings.validation.tooLarge'),
        (value) => Number(value) <= MAX_MEBIBYTES
      ),
  });
  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<SettingsForm>({
    resolver: yupResolver(schema),
    defaultValues: { serverName: '', maxUploadSizeMb: '' },
  });

  useEffect(() => {
    if (data) {
      reset({
        serverName: data.serverName.trim(),
        maxUploadSizeMb: String(Math.max(1, Math.ceil(data.maxUploadSize / MEBIBYTE))),
      });
    }
  }, [data, reset]);

  const { mutate, isPending: isSaving } = useMutation({
    mutationFn: (values: SettingsForm) =>
      server.client.settings.update({
        maxUploadSize: Number(values.maxUploadSizeMb) * MEBIBYTE,
        serverName: values.serverName.trim(),
      }),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKey, settings);
      toast.success(t('connections.details.serverSettings.saved'));
    },
    onError: (error) => toast.error(tApiErr(t, error, 'connections.details.serverSettings.saveFailed')),
  });

  return (
    <Panel>
      <Text.H3>{t('connections.details.serverSettings.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>
        {t('connections.details.serverSettings.description')}
      </Text.S>
      {isError ? (
        <Text.S color={theme.colors.text.danger}>{t('connections.details.serverSettings.loadFailed')}</Text.S>
      ) : (
        <>
          <Controller
            control={control}
            name="serverName"
            render={({ field }) => (
              <Input
                label={t('inputs.serverName')}
                placeholder={t('placeholders.serverName')}
                value={field.value}
                onChangeText={field.onChange}
                onBlur={field.onBlur}
                disabled={isPending || isSaving}
                error={errors.serverName?.message}
                onSubmitEditing={handleSubmit((values) => mutate(values))}
              />
            )}
          />
          <Controller
            control={control}
            name="maxUploadSizeMb"
            render={({ field }) => (
              <Input
                label={t('connections.details.serverSettings.maxUploadSize')}
                info={t('connections.details.serverSettings.maxUploadSizeInfo')}
                value={field.value}
                onChangeText={field.onChange}
                onBlur={field.onBlur}
                keyboardType="number-pad"
                disabled={isPending || isSaving}
                error={errors.maxUploadSizeMb?.message}
                onSubmitEditing={handleSubmit((values) => mutate(values))}
              />
            )}
          />
          <Actions>
            <Button onPress={handleSubmit((values) => mutate(values))} loading={isSaving} disabled={isPending}>
              {t('common.actions.save')}
            </Button>
          </Actions>
        </>
      )}
    </Panel>
  );
};
