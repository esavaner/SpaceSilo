import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';
import { Button } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { ActionRow, Panel, SecondaryText } from './layout';

export function PermissionNotice({ description }: { description: string }) {
  const { t } = useTranslation();
  const openSettings = () => {
    void Linking.openSettings().catch(() => toast.error('openSettingsFailed', t('phone.settingsFailed')));
  };

  return (
    <Panel>
      <SecondaryText>{description}</SecondaryText>
      <ActionRow>
        <Button onPress={openSettings}>{t('phone.openSettings')}</Button>
      </ActionRow>
    </Panel>
  );
}
