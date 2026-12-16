import {
  MAX_DERIVATIVE_SIZE,
  requiredString,
  requiredTrimmedString,
  type ServerStateResponse,
  type SettingsResponse,
} from '@repo/shared/common';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, LoadingState, Switch, Text, theme } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { FormInput } from './FormInput';
import { ActionRow, Panel, SecondaryText, Section } from './layout';
import { GalleryMaintenance, useMediaJob } from './server-media-settings';

const MEBIBYTE = 1024 * 1024;
const MAX_MEBIBYTES = Math.floor(Number.MAX_SAFE_INTEGER / MEBIBYTE);

function formValues(settings: SettingsResponse) {
  return {
    serverName: settings.serverName,
    maxUploadSizeMb: String(Math.ceil(settings.maxUploadSize / MEBIBYTE)),
    previewsEnabled: settings.previewsEnabled,
    thumbnailMaxSize: String(settings.thumbnailMaxSize),
    previewMaxSize: String(settings.previewMaxSize),
  };
}

type Props = { server: ServerConnectionWithClient; visible: boolean };

export function ServerSettings({ server, visible }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const queryKey = ['server-settings', server.id];
  const { data, isError } = useQuery({
    queryKey,
    queryFn: server.client.settings.get,
    enabled: visible,
  });
  const maintenance = useMediaJob(server, visible);
  const size = z
    .string()
    .refine(
      (value) => /^[1-9]\d*$/.test(value) && Number(value) <= MAX_DERIVATIVE_SIZE,
      t('mediaSettings.invalidSize', { maximum: MAX_DERIVATIVE_SIZE })
    );
  const schema = z.object({
    serverName: requiredTrimmedString(t('api.server.name')),
    maxUploadSizeMb: requiredString(t('limits.required'))
      .regex(/^\d+$/, t('limits.integer'))
      .refine((value) => Number(value) > 0, t('limits.positive'))
      .refine((value) => Number(value) <= MAX_MEBIBYTES, t('limits.tooLarge')),
    previewsEnabled: z.boolean(),
    thumbnailMaxSize: size,
    previewMaxSize: size,
  });
  const {
    control,
    handleSubmit,
    reset,
    formState: { isDirty, dirtyFields },
  } = useForm({
    resolver: zodResolver(schema),
    values: data && formValues(data),
  });

  const { mutate, isPending: isSaving } = useMutation({
    mutationFn: server.client.settings.update,
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKey, settings);
      queryClient.setQueryData<ServerStateResponse>(
        ['server-state', server.id],
        (state) => state && { ...state, serverName: settings.serverName }
      );
      reset(formValues(settings));
      if (settings.previewsEnabled !== data?.previewsEnabled) {
        void queryClient.invalidateQueries({ queryKey: ['viewer-media', server.id], refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: ['gallery'], refetchType: 'none' });
      }
      toast.success(t('limits.saved'));
    },
    onError: (error) => toast.error(tApiErr(t, error, 'limits.saveFailed')),
  });

  if (!visible) return null;
  if (isError) return <Text.S color={theme.colors.error.default}>{t('limits.loadFailed')}</Text.S>;
  if (!data) return <LoadingState label={t('loading')} />;

  const mediaBusy = maintenance.busy || isSaving;
  const mediaChanged = dirtyFields.previewsEnabled || dirtyFields.thumbnailMaxSize || dirtyFields.previewMaxSize;
  const apply = handleSubmit((values) => {
    mutate({
      serverName: values.serverName,
      // Preserve exact byte limits that the whole-MB field cannot represent.
      maxUploadSize: dirtyFields.maxUploadSizeMb ? Number(values.maxUploadSizeMb) * MEBIBYTE : data.maxUploadSize,
      previewsEnabled: values.previewsEnabled,
      thumbnailMaxSize: Number(values.thumbnailMaxSize),
      previewMaxSize: Number(values.previewMaxSize),
    });
  });

  return (
    <>
      <Panel>
        <Text.H3>{t('limits.title')}</Text.H3>
        <SecondaryText>{t('limits.help')}</SecondaryText>
        <FormInput
          control={control}
          name="serverName"
          label={t('form.server')}
          placeholder={t('form.serverHint')}
          disabled={isSaving}
        />
        <FormInput
          control={control}
          name="maxUploadSizeMb"
          label={t('limits.upload')}
          info={t('limits.uploadHelp')}
          keyboardType="number-pad"
          disabled={isSaving}
        />
        <Section>
          <Text.H3>{t('mediaSettings.title')}</Text.H3>
          <Controller
            control={control}
            name="previewsEnabled"
            render={({ field }) => (
              <Switch
                label={t('mediaSettings.enable')}
                checked={field.value}
                disabled={mediaBusy}
                onValueChange={field.onChange}
              />
            )}
          />
          <SecondaryText>{t('mediaSettings.enableHelp')}</SecondaryText>
          <FormInput
            control={control}
            name="thumbnailMaxSize"
            label={t('mediaSettings.thumbnailSize')}
            keyboardType="number-pad"
            disabled={mediaBusy}
          />
          <FormInput
            control={control}
            name="previewMaxSize"
            label={t('mediaSettings.previewSize')}
            keyboardType="number-pad"
            disabled={mediaBusy}
          />
          <SecondaryText>{t('mediaSettings.sizeHelp')}</SecondaryText>
        </Section>
        <ActionRow>
          <Button
            onPress={() => void apply()}
            disabled={!isDirty || isSaving || Boolean(maintenance.busy && mediaChanged)}
            loading={isSaving}
          >
            {t('apply')}
          </Button>
        </ActionRow>
      </Panel>
      <GalleryMaintenance
        server={server}
        maintenance={maintenance}
        disabled={isSaving || isDirty}
        previewsEnabled={data.previewsEnabled}
      />
    </>
  );
}
