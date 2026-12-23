import {
  MAX_DERIVATIVE_SIZE,
  requiredString,
  requiredTrimmedString,
  type ServerStateResponse,
  type SettingsResponse,
} from '@repo/shared/common';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Icon, LoadingState, Switch, Text, theme } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { z } from 'zod';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { FormInput } from './FormInput';
import { CompactStack, FormActions, SecondaryText, Section, WrappingGrid } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { MediaJobControls, useMediaJob } from './server-media-settings';

const Field = styled.View`
  flex-grow: 1;
  flex-basis: 172px;
  min-width: 0;
`;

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

type Props = { server: ServerConnectionWithClient; visible: boolean; children: ReactNode };

export function ServerSettings({ server, visible, children }: Props) {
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
    values: data
      ? formValues(data)
      : { serverName: '', maxUploadSizeMb: '', previewsEnabled: false, thumbnailMaxSize: '', previewMaxSize: '' },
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
      toast.success('limitsSaved', t('limits.saved'));
    },
    onError: (error) => toast.error('limitsSaveFailed', tApiErr(t, error, 'limits.saveFailed')),
  });

  if (!visible) return null;
  const galleryMaintenance = (
    <SettingsPanel>
      <SettingsHeading icon={Icon.RefreshCw} title={t('mediaSettings.maintenance')} />
      {children}
      {data && (
        <MediaJobControls
          server={server}
          maintenance={maintenance}
          disabled={isSaving || isDirty || isError}
          previewsEnabled={data.previewsEnabled}
        />
      )}
    </SettingsPanel>
  );
  if (isError || !data) {
    return (
      <>
        {isError ? (
          <Text.S color={theme.colors.error.default}>{t('limits.loadFailed')}</Text.S>
        ) : (
          <LoadingState label={t('loading')} />
        )}
        {galleryMaintenance}
      </>
    );
  }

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
      <SettingsPanel>
        <Section>
          <SettingsHeading icon={Icon.Settings} title={t('limits.general')} />
          <WrappingGrid>
            <Field>
              <FormInput
                control={control}
                name="serverName"
                label={t('form.server')}
                placeholder={t('form.serverHint')}
                disabled={isSaving}
              />
            </Field>
            <Field>
              <FormInput
                control={control}
                name="maxUploadSizeMb"
                label={t('limits.upload')}
                keyboardType="number-pad"
                disabled={isSaving}
              />
            </Field>
          </WrappingGrid>
          <SecondaryText>{t('limits.uploadHelp')}</SecondaryText>
        </Section>
        <Section>
          <SettingsHeading icon={Icon.Image} title={t('mediaSettings.title')} />
          <CompactStack>
            <Controller
              control={control}
              name="previewsEnabled"
              render={({ field }) => (
                <Switch
                  reverse
                  label={t('mediaSettings.enable')}
                  checked={field.value}
                  disabled={mediaBusy}
                  onValueChange={field.onChange}
                />
              )}
            />
            <SecondaryText>{t('mediaSettings.enableHelp')}</SecondaryText>
          </CompactStack>
          <WrappingGrid>
            <Field>
              <FormInput
                control={control}
                name="thumbnailMaxSize"
                label={t('mediaSettings.thumbnailSize')}
                keyboardType="number-pad"
                disabled={mediaBusy}
              />
            </Field>
            <Field>
              <FormInput
                control={control}
                name="previewMaxSize"
                label={t('mediaSettings.previewSize')}
                keyboardType="number-pad"
                disabled={mediaBusy}
              />
            </Field>
          </WrappingGrid>
          <SecondaryText>{t('mediaSettings.sizeHelp')}</SecondaryText>
        </Section>
        <FormActions>
          <Button
            onPress={() => void apply()}
            disabled={!isDirty || isSaving || Boolean(maintenance.busy && mediaChanged)}
            loading={isSaving}
          >
            {t('limits.apply')}
          </Button>
        </FormActions>
      </SettingsPanel>
      {galleryMaintenance}
    </>
  );
}
