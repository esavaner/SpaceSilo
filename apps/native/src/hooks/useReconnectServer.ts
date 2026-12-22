import { toast } from '@/lib/toast';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

export function useReconnectServer(server?: ServerConnectionWithClient) {
  const { t } = useTranslation();
  return useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!(await server?.client.reconnect())) {
        throw server?.client.loginError ?? new Error('Reconnect failed');
      }
    },
    onSuccess: () => toast.success('connectionRestored', t('connections.restored')),
    onError: (error) => toast.error('connectionFailed', tApiErr(t, error, 'connections.retryFailed')),
  });
}
