import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { yupResolver } from '@hookform/resolvers/yup';
import { Button, LoadingState, Text, theme } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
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
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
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
    serverName: yup.string().trim().required(t('api.server.name')),
    maxUploadSizeMb: yup
      .string()
      .required(t('limits.required'))
      .matches(/^\d+$/, t('limits.integer'))
      .test('positive', t('limits.positive'), (value) => Number(value) > 0)
      .test('safe', t('limits.tooLarge'), (value) => Number(value) <= MAX_MEBIBYTES),
  });
  const { control, handleSubmit, reset, setFocus } = useForm<SettingsForm>({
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
      toast.success(t('limits.saved'));
    },
    onError: (error) => toast.error(tApiErr(t, error, 'limits.saveFailed')),
  });

  const submit = formSubmit(handleSubmit, mutate, isSaving);
  return (
    <Panel>
      <Text.H3>{t('limits.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>{t('limits.help')}</Text.S>
      {isPending ? (
        <LoadingState label={t('loading')} />
      ) : isError ? (
        <Text.S color={theme.colors.error.default}>{t('limits.loadFailed')}</Text.S>
      ) : (
        <>
          <FormInput
            control={control}
            name="serverName"
            label={t('form.server')}
            placeholder={t('form.serverHint')}
            disabled={isSaving}
            {...formInputActions(submit, () => setFocus('maxUploadSizeMb'))}
          />
          <FormInput
            control={control}
            name="maxUploadSizeMb"
            label={t('limits.upload')}
            info={t('limits.uploadHelp')}
            keyboardType="number-pad"
            disabled={isSaving}
            {...formInputActions(submit)}
          />
          <Actions>
            <Button onPress={submit} loading={isSaving}>
              {t('save')}
            </Button>
          </Actions>
        </>
      )}
    </Panel>
  );
};
