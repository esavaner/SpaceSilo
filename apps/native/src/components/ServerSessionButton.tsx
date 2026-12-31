import { ClientStatus } from '@/api/_client';
import { useReconnectServer } from '@/hooks/useReconnectServer';
import { tApiErr } from '@/i18n/translate';
import { toast } from '@/lib/toast';
import { useTVReturnFocus } from '@/tv';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { Button } from '@repo/shared/native';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

type Props = {
  server: ServerConnectionWithClient;
  onTvSignIn?: (baseUrl: string) => void;
};

export function ServerSessionButton({ server, onTvSignIn }: Props) {
  const { t } = useTranslation();
  const { mutate: retry, isPending: retrying } = useReconnectServer(server);
  const { mutate: logout, isPending: loggingOut } = useMutation({
    mutationFn: () => server.client.logout(),
    onSuccess: () => toast.success('signedOut', t('connections.loggedOut')),
    onError: (error) => toast.error('signOutFailed', tApiErr(t, error, 'connections.logoutFailed')),
  });

  const focus = useTVReturnFocus(retrying || loggingOut);
  if (server.client.status === ClientStatus.LOGGED_IN) {
    return (
      <Button
        {...focus}
        variant={onTvSignIn ? 'secondary' : 'destructive'}
        onPress={() => logout()}
        loading={loggingOut}
      >
        {t('connections.logout')}
      </Button>
    );
  }
  if (onTvSignIn && server.client.status === ClientStatus.LOGGED_OUT) {
    return (
      <Button {...focus} onPress={() => onTvSignIn(server.baseUrl)}>
        {t('connections.login')}
      </Button>
    );
  }
  return (
    <Button {...focus} variant="secondary" onPress={() => retry()} loading={retrying}>
      {t('connections.retry')}
    </Button>
  );
}
