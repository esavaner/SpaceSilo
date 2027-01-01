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
  const syncReviewId = destination.selectedServer?.client.account?.syncReviewId ?? undefined;
  const review =
    syncReviewId &&
    (syncReviewId !== sync.profile.syncReviewId ||
      destination.selectedServer?.id !== sync.profile.serverId ||
      destination.selectedServer?.client.account?.id !== sync.profile.accountId);

  const save = async () => {
    setSubmitted(true);
    const server = destination.selectedServer;
    const shelf = destination.targetShelf;
    if (!server?.client.account?.id || !shelf?.id || destination.isShelvesLoading) return;
    setSaving(true);
    try {
      const saved = await sync.saveSettings({
        serverId: server.id,
        accountId: server.client.account.id,
        syncReviewId,
        personalShelfId: shelf.id,
        intervalMinutes: Number(draftInterval),
        wifiOnly: draftWifiOnly,
        chargingOnly: draftChargingOnly,
        collisionPolicy: draftCollisionPolicy,
      });
      if (!saved) {
        toast.error('syncSettingsFailed', t('sync.saveFailed'));
        return;
      }
      closeModal();
    } catch (error) {
      console.error('Failed to save device sync settings', error);
      toast.error('syncSettingsFailed', t('sync.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      title={t(sync.profile.serverId ? 'nav.settings' : 'sync.setup.title')}
      message={t('sync.settings.help')}
      confirmLabel={t(review ? 'sync.confirmReview' : 'save')}
      loading={saving}
      onConfirm={save}
    >
      <CompactStack>
        {review && <Text.M>{t('sync.recoveryReview')}</Text.M>}
        {destination.availableServers.length === 1 && destination.selectedServer && destination.targetShelf && (
          <InsetPanel>
            <SecondaryText>{t('sync.target')}</SecondaryText>
            <Text.M>
              {t('sync.targetValue', { server: destination.selectedServer.label, shelf: destination.targetShelf.name })}
            </Text.M>
          </InsetPanel>
        )}
        <UploadDestinationFields
          disabled={saving}
          destination={destination}
          submitted={submitted}
          shelfRequired={t('sync.settings.noShelf')}
        />
        {submitted && destination.targetShelf && !destination.selectedServer?.client.account?.id && (
          <InputInfo error>{t('sync.signIn')}</InputInfo>
        )}
        {sync.profile.serverId ? <SecondaryText>{t('sync.settings.accountHelp')}</SecondaryText> : null}
      </CompactStack>
      <Section>
        <Select
          disabled={saving}
          label={t('sync.settings.interval')}
          closeLabel={t('close')}
          value={draftInterval}
          onValueChange={setDraftInterval}
          options={Object.entries(syncIntervals).map(([value, key]) => ({ value, label: t(key) }))}
        />
        <Select
          disabled={saving}
          label={t('sync.settings.collisions')}
          closeLabel={t('close')}
          value={draftCollisionPolicy}
          onValueChange={(value) => setDraftCollisionPolicy(value as 'rename' | 'skip')}
          options={[
            { value: 'rename', label: t('keepBoth') },
            { value: 'skip', label: t('skip') },
          ]}
        />
        <Switch
          reverse
          disabled={saving}
          checked={draftWifiOnly}
          onValueChange={setDraftWifiOnly}
          label={t('sync.settings.wifi')}
        />
        <Switch
          disabled={saving}
          reverse
          checked={draftChargingOnly}
          onValueChange={setDraftChargingOnly}
          label={t('sync.settings.charging')}
        />
      </Section>
    </FormModal>
  );
};
