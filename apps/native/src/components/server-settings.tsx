import {
  MAX_DERIVATIVE_SIZE,
  requiredString,
  requiredTrimmedString,
  type ServerStateResponse,
  type SettingsResponse,
} from '@repo/shared/common';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Icon, ErrorMessage, InputInfo, LoadingState, Switch } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useController, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { FormInput, formInputActions, formSubmit } from './FormInput';
import { FormActions, SecondaryText, Section, WrappingGrid } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { MediaJobControls, useMediaJob } from './server-media-settings';

const fieldStyle = { flexGrow: 1, flexBasis: 172, minWidth: 0 };

const mediaSizeFields = [
  ['thumbnailMaxSize', 'mediaSettings.thumbnailSize'],
  ['previewMaxSize', 'mediaSettings.previewSize'],
] as const;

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
    setFocus,
    reset,
    formState: { isDirty, dirtyFields, isSubmitted },
  } = useForm({
    resolver: zodResolver(schema),
    values: data
      ? formValues(data)
      : { serverName: '', maxUploadSizeMb: '', previewsEnabled: false, thumbnailMaxSize: '', previewMaxSize: '' },
  });

  const { field: previews } = useController({ control, name: 'previewsEnabled' });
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
        {isError ? <ErrorMessage>{t('limits.loadFailed')}</ErrorMessage> : <LoadingState label={t('loading')} />}
        {galleryMaintenance}
      </>
    );
  }

  const mediaBusy = maintenance.busy || isSaving;
  const mediaChanged = dirtyFields.previewsEnabled || dirtyFields.thumbnailMaxSize || dirtyFields.previewMaxSize;
  const formError = !isDirty
    ? t('form.noChanges')
    : maintenance.busy && mediaChanged
      ? t('api.server.mediaBusy')
      : undefined;
  const apply = formSubmit(
    handleSubmit,
    (values) => {
      if (formError) return;
      mutate({
        serverName: values.serverName,
        // Preserve exact byte limits that the whole-MB field cannot represent.
        maxUploadSize: dirtyFields.maxUploadSizeMb ? Number(values.maxUploadSizeMb) * MEBIBYTE : data.maxUploadSize,
        previewsEnabled: values.previewsEnabled,
        thumbnailMaxSize: Number(values.thumbnailMaxSize),
        previewMaxSize: Number(values.previewMaxSize),
      });
    },
    isSaving
  );

  return (
    <>
      <SettingsPanel>
        <Section>
          <SettingsHeading icon={Icon.Settings} title={t('limits.general')} />
          <WrappingGrid>
            <FormInput
              wrapperStyle={fieldStyle}
              control={control}
              name="serverName"
              required
              {...formInputActions(apply, () => setFocus('maxUploadSizeMb'))}
              label={t('form.server')}
              placeholder={t('form.serverHint')}
              disabled={isSaving}
            />
            <FormInput
              wrapperStyle={fieldStyle}
              control={control}
              name="maxUploadSizeMb"
              required
              info={t('limits.uploadHelp')}
              {...formInputActions(apply, mediaBusy ? undefined : () => setFocus('thumbnailMaxSize'))}
              label={t('limits.upload')}
              keyboardType="number-pad"
              disabled={isSaving}
            />
          </WrappingGrid>
        </Section>
        <Section>
          <SettingsHeading icon={Icon.Image} title={t('mediaSettings.title')} />
          <Switch
            reverse
            label={t('mediaSettings.enable')}
            info={t('mediaSettings.enableHelp')}
            checked={previews.value}
            disabled={mediaBusy}
            onValueChange={previews.onChange}
          />
          <WrappingGrid>
            {mediaSizeFields.map(([name, label]) => (
              <FormInput
                key={name}
                wrapperStyle={fieldStyle}
                control={control}
                name={name}
                required
                {...formInputActions(apply, name === 'thumbnailMaxSize' ? () => setFocus('previewMaxSize') : undefined)}
                label={t(label)}
                keyboardType="number-pad"
                disabled={mediaBusy}
              />
            ))}
          </WrappingGrid>
          <SecondaryText>{t('mediaSettings.sizeHelp')}</SecondaryText>
        </Section>
        {isSubmitted && formError && <InputInfo error>{formError}</InputInfo>}
        <FormActions>
          <Button onPress={apply} loading={isSaving}>
            {t('limits.apply')}
          </Button>
        </FormActions>
      </SettingsPanel>
      {galleryMaintenance}
    </>
  );
}
