import { SecondaryText, Section } from '../layout';
import { useState } from 'react';
import { Button, InputInfo, Modal, ModalButtons, ModalTitle, Select, Switch, useModal } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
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
    loggedInOnly: true,
    personalGroupOnly: true,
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
        toast.error(t('sync.settings.saveFailed'));
        return;
      }
      closeModal();
    } catch (error) {
      console.error('Failed to save device sync settings', error);
      toast.error(t('sync.settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('nav.settings')}>
      <ModalTitle>{t('nav.settings')}</ModalTitle>
      <SecondaryText>{t('sync.settings.help')}</SecondaryText>
      <SecondaryText>{t('sync.settings.accountHelp')}</SecondaryText>
      <Section>
        <UploadDestinationFields
          destination={destination}
          submitted={submitted}
          groupRequired={t('sync.settings.noGroup')}
          showGroupSelect={false}
        />
        {submitted && destination.targetGroup && !destination.selectedServer?.client.account?.id && (
          <InputInfo error>{t('sync.signIn')}</InputInfo>
        )}
        <Select
          label={t('sync.settings.interval')}
          closeLabel={t('close')}
          value={draftInterval}
          onValueChange={setDraftInterval}
          options={[
            { value: '360', label: t('sync.sixHours') },
            { value: '720', label: t('sync.twelveHours') },
            { value: '1440', label: t('sync.daily') },
            { value: '10080', label: t('sync.weekly') },
          ]}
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
        <Switch checked={draftWifiOnly} onValueChange={setDraftWifiOnly} label={t('sync.settings.wifi')} />
        <Switch checked={draftChargingOnly} onValueChange={setDraftChargingOnly} label={t('sync.settings.charging')} />
      </Section>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('cancel')}
        </Button>
        <Button onPress={() => void save()} loading={saving}>
          {t('save')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
