import { useState } from 'react';
import { Button, Modal, ModalButtons, ModalTitle, Select, Switch, Text, theme, useModal } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { UploadDestinationFields } from '@/components/UploadDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const FieldGroup = styled.View`
  gap: ${theme.spacing[300]};
`;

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
  const [intervalMinutes, wifiOnly, chargingOnly, collisionPolicy] = [
    sync.profile.intervalMinutes,
    sync.profile.wifiOnly,
    sync.profile.chargingOnly,
    sync.profile.collisionPolicy,
  ];
  const [draftInterval, setDraftInterval] = useState(String(intervalMinutes));
  const [draftWifiOnly, setDraftWifiOnly] = useState(sync.profile.serverId ? wifiOnly : true);
  const [draftChargingOnly, setDraftChargingOnly] = useState(chargingOnly);
  const [draftCollisionPolicy, setDraftCollisionPolicy] = useState(collisionPolicy);
  const [saving, setSaving] = useState(false);
  const canSave =
    Boolean(destination.selectedServer?.client.account?.id && destination.targetGroup) && !destination.isGroupsLoading;

  const save = async () => {
    const server = destination.selectedServer;
    const group = destination.targetGroup;
    if (!server?.client.account?.id || !group?.id) {
      toast.error(t('deviceMedia.sync.settings.saveFailed'));
      return;
    }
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
        toast.error(t('deviceMedia.sync.settings.saveFailed'));
        return;
      }
      closeModal();
    } catch (error) {
      console.error('Failed to save device sync settings', error);
      toast.error(t('deviceMedia.sync.settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('deviceMedia.sync.settings.title')}>
      <ModalTitle>{t('deviceMedia.sync.settings.title')}</ModalTitle>
      <Description>{t('deviceMedia.sync.settings.description')}</Description>
      <Description>{t('deviceMedia.sync.settings.accountChangeWarning')}</Description>
      <FieldGroup>
        <UploadDestinationFields
          destination={destination}
          groupRequired={t('deviceMedia.sync.settings.noPersonalGroup')}
          showGroupSelect={false}
        />
        <Select
          label={t('deviceMedia.sync.settings.interval')}
          closeLabel={t('common.actions.close')}
          value={draftInterval}
          onValueChange={setDraftInterval}
          options={[
            { value: '360', label: t('deviceMedia.sync.intervals.sixHours') },
            { value: '720', label: t('deviceMedia.sync.intervals.twelveHours') },
            { value: '1440', label: t('deviceMedia.sync.intervals.daily') },
            { value: '10080', label: t('deviceMedia.sync.intervals.weekly') },
          ]}
        />
        <Select
          label={t('deviceMedia.sync.settings.collisionPolicy')}
          closeLabel={t('common.actions.close')}
          value={draftCollisionPolicy}
          onValueChange={(value) => setDraftCollisionPolicy(value as 'rename' | 'skip')}
          options={[
            { value: 'rename', label: t('deviceMedia.sync.collisionPolicy.rename') },
            { value: 'skip', label: t('deviceMedia.sync.collisionPolicy.skip') },
          ]}
        />
        <Switch
          checked={draftWifiOnly}
          onValueChange={setDraftWifiOnly}
          label={t('deviceMedia.sync.settings.wifiOnly')}
        />
        <Switch
          checked={draftChargingOnly}
          onValueChange={setDraftChargingOnly}
          label={t('deviceMedia.sync.settings.chargingOnly')}
        />
      </FieldGroup>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={() => void save()} disabled={!canSave || saving} loading={saving}>
          {t('common.actions.save')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
