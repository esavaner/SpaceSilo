import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';
import { Button } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { FormActions, Panel, SecondaryText } from './layout';

export function PermissionNotice({ description }: { description: string }) {
  const { t } = useTranslation();
  const openSettings = () => {
    void Linking.openSettings().catch(() => toast.error('openSettingsFailed', t('phone.settingsFailed')));
  };

  return (
    <Panel>
      <SecondaryText>{description}</SecondaryText>
      <FormActions>
        <Button variant="secondary" onPress={openSettings}>
          {t('phone.openSettings')}
        </Button>
      </FormActions>
    </Panel>
  );
}
