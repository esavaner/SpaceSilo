import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { router, usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { NotificationResponse } from '@repo/shared/common';
import { serverToast, toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { notificationSummary } from '@/utils/notifications';
import { useServerQueries } from './useServerQueries';
import { useToastHistory } from './useToastHistory';

const NotificationsContext = createContext<ReturnType<typeof useActivity> | null>(null);

function useActivity() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { filteredServers } = useServerContext();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const pathname = usePathname();
  const viewing = pathname === '/notifications';
  const local = useToastHistory(pathname);
  const { data, errors, sources, isLoading } = useServerQueries<NotificationResponse>({
    resource: 'notifications',
    servers: filteredServers,
    params: (server) => [server.client.account?.id],
    queryFn: (server) => server.client.notifications.list(),
    enabled: active,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (viewing) void client.invalidateQueries({ queryKey: ['notifications'] });
  }, [client, viewing]);

  // Each account's first successful load is a baseline. Uploads and manual backups already have toasts.
  const seen = useRef(new Map<string, Set<string>>());
  useEffect(() => {
    const next = new Map<string, Set<string>>();
    for (const [index, server] of filteredServers.entries()) {
      const entries = sources[index].pages[0];
      if (!entries) continue;
      const account = `${server.id}:${server.client.account?.id}`;
      const previous = seen.current.get(account);
      const identity = (item: NotificationResponse) => `${item.id}:${item.createdAt}`;
      next.set(account, new Set(entries.map(identity)));
      if (!previous || !active || viewing) continue;
      const latest = entries.find(
        (item) =>
          !item.read && (item.event.kind === 'invite' || item.event.kind === 'scan') && !previous.has(identity(item))
      );
      if (!latest) continue;
      const { title, tone } = notificationSummary(t, latest.event);
      serverToast[tone](title, {
        description: server.label,
        action: { label: t('details'), onClick: () => router.navigate('/notifications') },
      });
    }
    seen.current = next;
  }, [active, filteredServers, sources, t, viewing]);

  async function setRead(serverId: string, read: boolean, id?: string) {
    const server = filteredServers.find((item) => item.id === serverId);
    if (!server) return;
    try {
      await server.client.notifications.setRead({ read, id });
      await client.invalidateQueries({ queryKey: ['notifications', serverId] });
    } catch {
      toast.error(t('notifications.updateFailed'), { description: server.label });
    }
  }

  const unread = data.filter((item) => !item.read).length + local.entries.filter((item) => !item.read).length;
  return { data, local, isLoading, errors, unread, setRead };
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const activity = useActivity();
  return <NotificationsContext.Provider value={activity}>{children}</NotificationsContext.Provider>;
}

export function useNotifications() {
  const value = useContext(NotificationsContext);
  if (!value) throw new Error('useNotifications requires NotificationsProvider');
  return value;
}
