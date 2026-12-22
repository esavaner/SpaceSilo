import { useModal } from '@repo/shared/native';
import { Toaster } from '@repo/shared/native/toast';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { useServerContext } from '@/providers/ServerProvider';

export function ActivityToaster({ offset }: { offset?: number }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { allServers } = useServerContext();
  const { closeModal } = useModal();
  const openActivity = () => {
    closeModal();
    router.navigate('/notifications');
  };
  // TV has no Activity tab. Without a saved connection the shell redirects to setup or login.
  return (
    <Toaster
      offset={offset}
      onPress={!Platform.isTV && allServers.length ? openActivity : undefined}
      pressLabel={t('notifications.open')}
    />
  );
}
