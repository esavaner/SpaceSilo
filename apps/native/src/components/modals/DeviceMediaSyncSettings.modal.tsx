import { CompactStack, InsetPanel, SecondaryText, Section } from '../layout';
import { FormModal } from './Confirm.modal';
import { useState } from 'react';
import { syncIntervals } from '@/utils/device-media-sync-text';
import { InputInfo, Select, Switch, Text, useModal } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useTranslation } from 'react-i18next';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';

export const DeviceMediaSyncSettingsModal = () => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const sync = useDeviceMediaSync();
  const destination = useUploadDestination({
    initialServerId: sync.profile.serverId || undefined,
    includeAlbums: false,
    deviceMedia: true,
  });
  const { intervalMinutes, wifiOnly, chargingOnly, collisionPolicy } = sync.profile;
  const [draftInterval, setDraftInterval] = useState(String(intervalMinutes));
  const [draftWifiOnly, setDraftWifiOnly] = useState(sync.profile.serverId ? wifiOnly : true);
  const [draftChargingOnly, setDraftChargingOnly] = useState(chargingOnly);
  const [draftCollisionPolicy, setDraftCollisionPolicy] = useState(collisionPolicy);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const save = async () => {
    setSubmitted(true);
    const server = destination.selectedServer;
    const group = destination.targetGroup;
    if (!server?.client.account?.id || !group?.id || destination.isGroupsLoading) return;
    setSaving(true);
    try {
      const saved = await sync.saveSettings({
        serverId: server.id,
        accountId: server.client.account.id,
        personalGroupId: group.id,
        intervalMinutes: Number(draftInterval),
        wifiOnly: draftWifiOnly,
        chargingOnly: draftChargingOnly,
        collisionPolicy: draftCollisionPolicy,
      });
      if (!saved) {
        toast.error('syncSettingsFailed', t('sync.settings.saveFailed'));
        return;
      }
      closeModal();
    } catch (error) {
      console.error('Failed to save device sync settings', error);
      toast.error('syncSettingsFailed', t('sync.settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      title={t(sync.profile.serverId ? 'nav.settings' : 'sync.setup.title')}
      message={t('sync.settings.help')}
      confirmLabel={t('save')}
      loading={saving}
      disableClickOutside={saving}
      onConfirm={save}
    >
      <CompactStack>
        {destination.availableServers.length === 1 && destination.selectedServer && destination.targetGroup && (
          <InsetPanel>
            <SecondaryText>{t('sync.target')}</SecondaryText>
            <Text.M>
              {t('sync.targetValue', { server: destination.selectedServer.label, group: destination.targetGroup.name })}
            </Text.M>
          </InsetPanel>
        )}
        <UploadDestinationFields
          destination={destination}
          submitted={submitted}
          groupRequired={t('sync.settings.noGroup')}
        />
        {submitted && destination.targetGroup && !destination.selectedServer?.client.account?.id && (
          <InputInfo error>{t('sync.signIn')}</InputInfo>
        )}
        {sync.profile.serverId ? <SecondaryText>{t('sync.settings.accountHelp')}</SecondaryText> : null}
      </CompactStack>
      <Section>
        <Select
          label={t('sync.settings.interval')}
          closeLabel={t('close')}
          value={draftInterval}
          onValueChange={setDraftInterval}
          options={Object.entries(syncIntervals).map(([value, key]) => ({ value, label: t(key) }))}
        />
        <Select
          label={t('sync.settings.collisions')}
          closeLabel={t('close')}
          value={draftCollisionPolicy}
          onValueChange={(value) => setDraftCollisionPolicy(value as 'rename' | 'skip')}
          options={[
            { value: 'rename', label: t('keepBoth') },
            { value: 'skip', label: t('skip') },
          ]}
        />
        <Switch reverse checked={draftWifiOnly} onValueChange={setDraftWifiOnly} label={t('sync.settings.wifi')} />
        <Switch
          reverse
          checked={draftChargingOnly}
          onValueChange={setDraftChargingOnly}
          label={t('sync.settings.charging')}
        />
      </Section>
    </FormModal>
  );
};
